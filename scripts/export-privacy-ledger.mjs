import { createHash, createHmac, randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { spawn as nodeSpawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function hmacHex(secret, value) {
  return createHmac('sha256', secret).update(value, 'utf8').digest('hex');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_EXPORT_EVENT_COUNT = 100_000;
const MAX_EXPORT_PLAINTEXT_BYTES = 240 * 1024 * 1024;
const MAX_EXPORT_ARCHIVE_BYTES = 256 * 1024 * 1024;

const EVENT_TYPES = new Set([
  'account_erasure_requested',
  'voice_intro_consent_withdrawn',
  'voice_intro_erasure_requested',
  'private_photo_erasure_requested',
  'identity_l3_consent_withdrawn',
  'ad_consent_revoked',
  'gift_order_consent_withdrawn',
  'gift_address_draft_consent_withdrawn'
]);

function validEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return false;
  return Number.isSafeInteger(event.sequence) && event.sequence > 0 &&
    typeof event.event_id === 'string' && UUID.test(event.event_id) &&
    event.schema_version === 1 &&
    EVENT_TYPES.has(event.event_type) &&
    /^[a-f0-9]{64}$/i.test(event.subject_ref) &&
    (event.resource_ref === null || event.resource_ref === undefined || /^[a-f0-9]{64}$/i.test(event.resource_ref)) &&
    (!['gift_order_consent_withdrawn', 'gift_address_draft_consent_withdrawn'].includes(event.event_type) || typeof event.resource_ref === 'string') &&
    typeof event.occurred_at === 'string' && Number.isFinite(Date.parse(event.occurred_at)) &&
    typeof event.received_at === 'string' && Number.isFinite(Date.parse(event.received_at));
}

function signedHeaders(secret, timestamp, pathname) {
  return {
    'x-ledger-timestamp': timestamp,
    'x-ledger-signature': hmacHex(secret, timestamp + '.' + pathname)
  };
}

export async function fetchCompleteLedger({
  endpoint,
  authSecret,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  pageSize = 200,
  maxEventCount = MAX_EXPORT_EVENT_COUNT,
  maxPlaintextBytes = MAX_EXPORT_PLAINTEXT_BYTES
}) {
  const base = new URL(endpoint);
  const testLoopbackHttp = process.env.NODE_ENV === 'test' && base.protocol === 'http:' &&
    base.hostname === '127.0.0.1';
  if ((base.protocol !== 'https:' && !testLoopbackHttp) || base.pathname !== '/' || base.search || base.hash ||
      base.username || base.password || typeof authSecret !== 'string' || authSecret.length < 32 ||
      typeof fetchImpl !== 'function' || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500 ||
      !Number.isSafeInteger(maxEventCount) || maxEventCount < 0 || maxEventCount > MAX_EXPORT_EVENT_COUNT ||
      !Number.isSafeInteger(maxPlaintextBytes) || maxPlaintextBytes < 1 ||
      maxPlaintextBytes > MAX_EXPORT_PLAINTEXT_BYTES) {
    throw new Error('privacy_ledger_export_configuration_invalid');
  }

  const events = [];
  let plaintextBytes = 0;
  let after = 0;
  let watermark = null;
  while (watermark === null || after < watermark) {
    const url = new URL('/v1/events', base);
    url.searchParams.set('after', String(after));
    url.searchParams.set('limit', String(pageSize));
    if (watermark !== null) url.searchParams.set('through', String(watermark));
    const timestamp = String(Math.floor(now() / 1000));
    const signedPath = 'GET\n' + url.pathname + url.search;
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: signedHeaders(authSecret, timestamp, signedPath),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      });
    } catch {
      throw new Error('privacy_ledger_export_fetch_failed');
    }
    if (!response?.ok) throw new Error('privacy_ledger_export_http_' + (response?.status ?? 'unknown'));
    let page;
    try { page = await response.json(); } catch { throw new Error('privacy_ledger_export_invalid_json'); }
    if (!page || !Array.isArray(page.events) || !Number.isSafeInteger(page.watermark) ||
        page.watermark < 0 || !Number.isSafeInteger(page.next_after) || page.next_after < after) {
      throw new Error('privacy_ledger_export_invalid_page');
    }
    if (watermark === null) watermark = page.watermark;
    if (page.watermark !== watermark) throw new Error('privacy_ledger_export_watermark_changed');
    if (page.events.length === 0 && after < watermark) throw new Error('privacy_ledger_export_page_gap');
    for (const event of page.events) {
      if (!validEvent(event) || event.sequence !== after + 1) {
        throw new Error('privacy_ledger_export_sequence_gap_or_invalid_event');
      }
      if (events.length >= maxEventCount) {
        throw new Error('privacy_ledger_export_event_limit_exceeded');
      }
      const encodedEvent = JSON.stringify(event);
      plaintextBytes += Buffer.byteLength(encodedEvent, 'utf8') + 1;
      if (plaintextBytes > maxPlaintextBytes) {
        throw new Error('privacy_ledger_export_plaintext_limit_exceeded');
      }
      events.push(event);
      after = event.sequence;
    }
    if (page.next_after !== after) throw new Error('privacy_ledger_export_cursor_mismatch');
  }
  if (after !== watermark) throw new Error('privacy_ledger_export_incomplete');
  return { watermark, events };
}

function writeToChild(child, chunk) {
  return new Promise((resolve, reject) => {
    if (child.stdin.destroyed) return reject(new Error('age_input_closed'));
    if (child.stdin.write(chunk)) return resolve();
    child.stdin.once('drain', resolve);
    child.stdin.once('error', reject);
  });
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

export async function writeEncryptedLedgerExport({
  endpoint = process.env.PRIVACY_RECOVERY_LEDGER_URL,
  authSecret = process.env.PRIVACY_RECOVERY_LEDGER_HMAC_SECRET,
  recipient = process.env.PRIVACY_LEDGER_AGE_RECIPIENT,
  outputDirectory = process.env.PRIVACY_LEDGER_BACKUP_DIR || './backups/privacy-ledger',
  fetchImpl = globalThis.fetch,
  spawnImpl = nodeSpawn,
  now = Date.now
} = {}) {
  if (typeof recipient !== 'string' || !recipient.startsWith('age1') ||
      typeof outputDirectory !== 'string' || !outputDirectory) {
    throw new Error('privacy_ledger_export_recipient_or_directory_missing');
  }
  const root = path.resolve(outputDirectory);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const rootInfo = await lstat(root);
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() ||
      await realpath(root) !== root ||
      (currentUid !== null && rootInfo.uid !== currentUid)) {
    throw new Error('privacy_ledger_export_directory_invalid');
  }
  await chmod(root, 0o700);
  const securedRoot = await lstat(root);
  if (!securedRoot.isDirectory() || securedRoot.isSymbolicLink() ||
      (securedRoot.mode & 0o077) !== 0 ||
      (currentUid !== null && securedRoot.uid !== currentUid)) {
    throw new Error('privacy_ledger_export_directory_permissions_invalid');
  }

  const { watermark, events } = await fetchCompleteLedger({ endpoint, authSecret, fetchImpl, now });
  const timestamp = new Date(now()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const fileName = 'vow-privacy-ledger-' + timestamp + '-seq-' + watermark + '-' + randomUUID() + '.ndjson.age';
  const finalPath = path.join(root, fileName);
  const tempPath = finalPath + '.' + randomUUID() + '.tmp';
  const checksumPath = finalPath + '.sha256';
  const checksumTemp = checksumPath + '.' + randomUUID() + '.tmp';
  let child;
  try {
    child = spawnImpl('age', ['--encrypt', '--recipient', recipient, '--output', tempPath], {
      stdio: ['pipe', 'ignore', 'pipe']
    });
    let stderr = '';
    child.stderr?.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
    const closed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error('age_encrypt_failed_' + code + ':' + stderr)));
    });
    const manifest = {
      record_type: 'vow_privacy_ledger_export',
      schema_version: 1,
      exported_at: new Date(now()).toISOString(),
      first_sequence: events.length ? events[0].sequence : 0,
      last_sequence: watermark,
      event_count: events.length
    };
    await writeToChild(child, JSON.stringify(manifest) + '\n');
    for (const event of events) await writeToChild(child, JSON.stringify(event) + '\n');
    await new Promise((resolve, reject) => {
      child.stdin.once('error', reject);
      child.stdin.end(resolve);
    });
    await closed;

    const archiveInfo = await lstat(tempPath);
    if (!archiveInfo.isFile() || archiveInfo.isSymbolicLink() || archiveInfo.size === 0 ||
        archiveInfo.size > MAX_EXPORT_ARCHIVE_BYTES) {
      throw new Error('privacy_ledger_export_archive_invalid');
    }
    const checksum = await sha256File(tempPath);
    await writeFile(checksumTemp, checksum + '  ' + fileName + '\n', { flag: 'wx', mode: 0o600 });
    await rename(tempPath, finalPath);
    await rename(checksumTemp, checksumPath);
    for (const filePath of [finalPath, checksumPath]) {
      const handle = await open(filePath, 'r+');
      try { await handle.sync(); } finally { await handle.close(); }
    }
    const directoryHandle = await open(root, fsConstants.O_RDONLY);
    try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
    return { archive: finalPath, checksum: checksumPath, sha256: checksum, watermark, eventCount: events.length };
  } catch (error) {
    child?.stdin?.destroy();
    await Promise.all([rm(tempPath, { force: true }), rm(checksumTemp, { force: true }), rm(finalPath, { force: true }), rm(checksumPath, { force: true })]);
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  writeEncryptedLedgerExport()
    .then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => {
      console.error('Privacy ledger export failed:', error?.message || 'unknown error');
      process.exitCode = 1;
    });
}
