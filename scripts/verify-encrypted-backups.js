import 'dotenv/config';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { constants as fsConstants } from 'node:fs';
import { lstat, readFile, readdir, open, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { verifyEncryptedLedgerExport } from './verify-privacy-ledger-export.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

const BACKUP_SETS = Object.freeze([
  { name: 'postgres', directoryEnv: 'OPS_POSTGRES_BACKUP_DIR', pattern: /^vow-postgres-.*\.dump\.age$/ },
  { name: 'privatePhoto', directoryEnv: 'OPS_PRIVATE_PHOTO_BACKUP_DIR', pattern: /^vow-private-media-.*\.tar\.age$/ },
  { name: 'privateVoice', directoryEnv: 'OPS_PRIVATE_VOICE_BACKUP_DIR', pattern: /^vow-private-media-.*\.tar\.age$/ },
  { name: 'identityL3', directoryEnv: 'OPS_PRIVATE_IDENTITY_L3_BACKUP_DIR', pattern: /^vow-private-media-.*\.tar\.age$/ }
]);

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Copy an untrusted archive through an already-open, no-follow file handle.
 * The digest is checked on the private snapshot, and all later verification
 * consumes that same snapshot rather than reopening the mutable bundle path.
 */
async function createPrivateArchiveSnapshot(sourcePath, expectedDigests, maxBytes = 256 * 1024 * 1024) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vow-ledger-snapshot-'));
  let sourceHandle;
  let targetHandle;
  try {
    sourceHandle = await open(sourcePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    const sourceInfo = await sourceHandle.stat();
    if (!sourceInfo.isFile() || sourceInfo.size < 1 || sourceInfo.size > maxBytes) {
      throw new Error('privacy_recovery_bundle_ledger_artifact_invalid');
    }
    const snapshotPath = path.join(directory, path.basename(sourcePath));
    targetHandle = await open(snapshotPath, 'wx', 0o600);
    for await (const chunk of sourceHandle.createReadStream({ autoClose: false })) {
      await targetHandle.writeFile(chunk);
    }
    await targetHandle.sync();
    await targetHandle.close();
    targetHandle = null;
    const digest = await sha256File(snapshotPath);
    if (expectedDigests.some(expected => digest.toLowerCase() !== expected.toLowerCase())) {
      throw new Error('privacy_recovery_bundle_ledger_digest_mismatch');
    }
    await writeFile(snapshotPath + '.sha256', digest + '  ' + path.basename(snapshotPath) + '\n', { mode: 0o600, flag: 'wx' });
    return { directory, snapshotPath, digest };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  } finally {
    await targetHandle?.close().catch(() => {});
    await sourceHandle?.close().catch(() => {});
  }
}

function waitForExit(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
}

/**
 * Authenticates an age archive and validates its plaintext container through a
 * streaming pipe. Decrypted bytes are never written to disk or retained here.
 */
export async function validateEncryptedArchive(archivePath, identityPath, format) {
  const identityInfo = await lstat(identityPath);
  if (!identityInfo.isFile() || identityInfo.isSymbolicLink()) {
    throw new Error('backup_identity_not_a_regular_file');
  }
  if (format === 'ledger') {
    const verifier = spawn('node', [path.join(SCRIPT_DIR, 'verify-privacy-ledger-export.mjs'), archivePath], {
      env: { ...process.env, PRIVACY_LEDGER_AGE_IDENTITY_FILE: identityPath },
      stdio: ['ignore', 'ignore', 'ignore']
    });
    const result = await waitForExit(verifier);
    if (result.code !== 0) throw new Error('backup_ledger_archive_authentication_or_format_invalid');
    return true;
  }
  if (format !== 'postgres' && format !== 'tar') {
    throw new Error('backup_archive_format_unsupported');
  }

  const decrypt = spawn('age', ['--decrypt', '--identity', identityPath, archivePath], {
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const validator = format === 'postgres'
    ? spawn('pg_restore', ['--list'], { stdio: ['pipe', 'ignore', 'ignore'] })
    : spawn('tar', ['--list', '--file=-'], { stdio: ['pipe', 'ignore', 'ignore'] });

  // A validator may exit early on malformed input; consume EPIPE without
  // leaking a stream error while still requiring both processes to succeed.
  validator.stdin.on('error', () => {});
  decrypt.stdout.pipe(validator.stdin);

  let decryptResult;
  let validatorResult;
  try {
    [decryptResult, validatorResult] = await Promise.all([
      waitForExit(decrypt),
      waitForExit(validator)
    ]);
  } catch {
    decrypt.kill();
    validator.kill();
    throw new Error('backup_crypto_validator_unavailable_or_failed');
  }

  if (decryptResult.code !== 0 || validatorResult.code !== 0) {
    throw new Error('backup_archive_authentication_or_format_invalid');
  }
  return true;
}

export async function verifyEncryptedBackupDirectory(directory, {
  pattern,
  name,
  ageIdentityFile,
  archiveValidator = validateEncryptedArchive
}) {
  if (!directory) return { name, status: 'not_configured', checked: 0, failures: [] };
  const root = path.resolve(directory);
  let rootInfo;
  try {
    rootInfo = await lstat(root);
  } catch (error) {
    return { name, status: 'failed', checked: 0, failures: [error?.code === 'ENOENT' ? 'backup_directory_missing' : 'backup_directory_unreadable'] };
  }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    return { name, status: 'failed', checked: 0, failures: ['backup_directory_not_a_real_directory'] };
  }

  const failures = [];
  let checked = 0;
  let cryptographicallyChecked = 0;
  if (ageIdentityFile) {
    try {
      const identityInfo = await lstat(ageIdentityFile);
      if (!identityInfo.isFile() || identityInfo.isSymbolicLink()) throw new Error('backup_identity_not_a_regular_file');
    } catch (error) {
      return { name, status: 'failed', checked: 0, failures: [error?.message || 'backup_identity_unreadable'] };
    }
  }

  const names = await readdir(root);
  for (const archiveName of names.filter(item => pattern.test(item)).sort()) {
    const archivePath = path.join(root, archiveName);
    const checksumPath = archivePath + '.sha256';
    try {
      const archiveInfo = await lstat(archivePath);
      const checksumInfo = await lstat(checksumPath);
      if (archiveInfo.isSymbolicLink() || !archiveInfo.isFile()) throw new Error('backup_archive_not_a_regular_file');
      if (checksumInfo.isSymbolicLink() || !checksumInfo.isFile()) throw new Error('backup_checksum_not_a_regular_file');
      const checksumText = await readFile(checksumPath, 'utf8');
      const match = checksumText.match(/^([a-f0-9]{64})\s+\*?([^\r\n]+)\s*$/i);
      if (!match || match[2] !== archiveName) throw new Error('backup_checksum_malformed_or_filename_mismatch');
      const actual = await sha256File(archivePath);
      if (actual.toLowerCase() !== match[1].toLowerCase()) throw new Error('backup_checksum_mismatch');
      if (ageIdentityFile) {
        const format = archiveName.endsWith('.dump.age') ? 'postgres' : 'tar';
        await archiveValidator(archivePath, ageIdentityFile, format);
        cryptographicallyChecked += 1;
      }
      checked += 1;
    } catch (error) {
      failures.push(error?.message || 'backup_verification_failed');
    }
  }
  if (checked === 0 && failures.length === 0) failures.push('no_encrypted_backup_found');
  const result = { name, status: failures.length ? 'failed' : 'verified', checked, failures };
  if (ageIdentityFile) result.cryptographicallyChecked = cryptographicallyChecked;
  return result;
}

function parseV4BundleManifest(manifestText, directoryName) {
  const lines = manifestText.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const format = lines[0];
  const isV5 = format === 'format=vow-backup-bundle-v5';
  if ((!isV5 && format !== 'format=vow-backup-bundle-v4') ||
      lines.length !== (isV5 ? 16 : 15)) {
    throw new Error('backup_bundle_manifest_format_invalid');
  }
  const value = (index, prefix) => {
    if (!lines[index]?.startsWith(prefix)) throw new Error('backup_bundle_manifest_field_invalid');
    return lines[index].slice(prefix.length);
  };
  const snapshotId = value(1, 'snapshot_id=');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(snapshotId) || snapshotId !== directoryName) {
    throw new Error('backup_bundle_snapshot_identity_invalid');
  }
  if (value(2, 'snapshot_consistency=') !== 'writer_quiesced') {
    throw new Error('backup_bundle_snapshot_consistency_invalid');
  }
  const artifacts = [
    { name: 'postgres', relativePath: value(3, 'postgres_archive='), digest: value(4, 'postgres_sha256='), format: 'postgres' },
    { name: 'privatePhoto', relativePath: value(5, 'private_photo_archive='), digest: value(6, 'private_photo_sha256='), format: 'tar' },
    { name: 'privateVoice', relativePath: value(7, 'private_voice_intro_archive='), digest: value(8, 'private_voice_intro_sha256='), format: 'tar' },
    { name: 'identityL3', relativePath: value(9, 'identity_l3_archive='), digest: value(10, 'identity_l3_sha256='), format: 'tar' },
    { name: 'privacyLedger', relativePath: value(11, 'privacy_ledger_archive='), digest: value(12, 'privacy_ledger_sha256='), format: 'ledger' }
  ];
  const expectedPaths = [
    `postgres/vow-postgres-${snapshotId}.dump.age`,
    `private-photo/vow-private-media-${snapshotId}.tar.age`,
    `private-voice-intro/vow-private-media-${snapshotId}.tar.age`,
    `identity-l3/vow-private-media-${snapshotId}.tar.age`
  ];
  for (let index = 0; index < expectedPaths.length; index += 1) {
    if (artifacts[index].relativePath !== expectedPaths[index]) {
      throw new Error('backup_bundle_artifact_path_invalid');
    }
  }
  if (!/^privacy-ledger\/vow-privacy-ledger-[0-9TZ]+-seq-(0|[1-9][0-9]*)-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\.ndjson\.age$/.test(artifacts[4].relativePath)) {
    throw new Error('backup_bundle_ledger_path_invalid');
  }
  for (const artifact of artifacts) {
    if (!/^[a-f0-9]{64}$/i.test(artifact.digest)) {
      throw new Error('backup_bundle_artifact_digest_invalid');
    }
  }
  const watermark = value(13, 'privacy_ledger_watermark=');
  const eventCount = value(14, 'privacy_ledger_event_count=');
  if (!/^(0|[1-9][0-9]*)$/.test(watermark) ||
      !/^(0|[1-9][0-9]*)$/.test(eventCount) || watermark !== eventCount ||
      !Number.isSafeInteger(Number(watermark)) || !Number.isSafeInteger(Number(eventCount))) {
    throw new Error('backup_bundle_ledger_watermark_invalid');
  }
  let snapshotLedgerSequence = null;
  if (isV5) {
    snapshotLedgerSequence = value(15, 'privacy_ledger_snapshot_sequence=');
    if (!/^(0|[1-9][0-9]*)$/.test(snapshotLedgerSequence) ||
        BigInt(snapshotLedgerSequence) > BigInt(watermark)) {
      throw new Error('backup_bundle_snapshot_ledger_sequence_invalid');
    }
  }
  return {
    format: isV5 ? 'vow-backup-bundle-v5' : 'vow-backup-bundle-v4',
    snapshotId,
    artifacts,
    snapshotLedgerSequence: snapshotLedgerSequence === null ? null : Number(snapshotLedgerSequence),
    ledgerWatermark: Number(watermark),
    ledgerEventCount: Number(eventCount)
  };
}

async function verifyBundleManifest(bundleDirectory, { manifestHmacSecret }) {
  if (typeof manifestHmacSecret !== 'string' || manifestHmacSecret.length < 32) {
    throw new Error('backup_manifest_hmac_secret_not_configured');
  }
  const manifestPath = path.join(bundleDirectory, 'manifest.txt');
  const checksumPath = path.join(bundleDirectory, 'manifest.sha256');
  const hmacPath = path.join(bundleDirectory, 'manifest.hmac');
  for (const file of [manifestPath, checksumPath, hmacPath]) {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error('backup_bundle_manifest_artifact_not_a_regular_file');
    }
  }
  const [manifestBytes, checksumText, hmacText] = await Promise.all([
    readFile(manifestPath), readFile(checksumPath, 'utf8'), readFile(hmacPath, 'utf8')
  ]);
  const checksumLines = checksumText.trimEnd().split(/\r?\n/);
  const expectedChecksumNames = new Set(['manifest.txt', 'manifest.hmac']);
  if (checksumLines.length !== 2) throw new Error('backup_bundle_manifest_checksum_invalid');
  for (const line of checksumLines) {
    const match = line.match(/^([a-f0-9]{64})\s+\*?(manifest\.txt|manifest\.hmac)$/i);
    if (!match || !expectedChecksumNames.delete(match[2])) {
      throw new Error('backup_bundle_manifest_checksum_invalid');
    }
    const fileBytes = match[2] === 'manifest.txt' ? manifestBytes : Buffer.from(hmacText, 'utf8');
    const actual = createHash('sha256').update(fileBytes).digest('hex');
    if (actual.toLowerCase() !== match[1].toLowerCase()) {
      throw new Error('backup_bundle_manifest_checksum_mismatch');
    }
  }
  if (expectedChecksumNames.size !== 0) throw new Error('backup_bundle_manifest_checksum_invalid');
  const expectedHmac = createHmac('sha256', manifestHmacSecret).update(manifestBytes).digest();
  const actualText = hmacText.trim();
  if (!/^[a-f0-9]{64}$/i.test(actualText)) throw new Error('backup_bundle_manifest_authentication_failed');
  const actualHmac = Buffer.from(actualText, 'hex');
  if (actualHmac.length !== expectedHmac.length || !timingSafeEqual(actualHmac, expectedHmac)) {
    throw new Error('backup_bundle_manifest_authentication_failed');
  }
  return manifestBytes.toString('utf8');
}

/**
 * Load replay input only from a complete v5 bundle whose manifest HMAC,
 * manifest sidecars, Ledger archive digest, archive sidecar, age decryption,
 * and NDJSON contents all verify. Legacy v4 bundles are deliberately
 * ineligible because they do not bind the PostgreSQL snapshot Ledger boundary.
 */
export async function loadVerifiedPrivacyLedgerFromBundle(bundleDirectory, {
  manifestHmacSecret,
  ageIdentityFile,
  ledgerVerifier = verifyEncryptedLedgerExport
} = {}) {
  if (typeof bundleDirectory !== 'string' || !bundleDirectory ||
      typeof ageIdentityFile !== 'string' || !ageIdentityFile) {
    throw new Error('privacy_recovery_bundle_import_configuration_invalid');
  }
  const root = path.resolve(bundleDirectory);
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || (rootInfo.mode & 0o077) !== 0) {
    throw new Error('privacy_recovery_bundle_directory_invalid');
  }
  const bundleName = path.basename(root);
  const manifestText = await verifyBundleManifest(root, { manifestHmacSecret });
  const parsed = parseV4BundleManifest(manifestText, bundleName);
  if (parsed.format !== 'vow-backup-bundle-v5' || parsed.snapshotLedgerSequence === null) {
    throw new Error('privacy_recovery_bundle_v5_required_for_import');
  }
  const ledger = parsed.artifacts.find(artifact => artifact.name === 'privacyLedger');
  if (!ledger) throw new Error('privacy_recovery_bundle_ledger_missing');
  const archivePath = path.join(root, ledger.relativePath);
  const archiveDirectory = path.dirname(archivePath);
  const [directoryInfo, archiveInfo, checksumInfo, identityInfo] = await Promise.all([
    lstat(archiveDirectory), lstat(archivePath), lstat(archivePath + '.sha256'), lstat(ageIdentityFile)
  ]);
  const checksumPath = archivePath + '.sha256';
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory() || (directoryInfo.mode & 0o077) !== 0 ||
      archiveInfo.isSymbolicLink() || !archiveInfo.isFile() || archiveInfo.nlink !== 1 ||
      archiveInfo.size < 1 || archiveInfo.size > 256 * 1024 * 1024 || (archiveInfo.mode & 0o077) !== 0 ||
      checksumInfo.isSymbolicLink() || !checksumInfo.isFile() || checksumInfo.nlink !== 1 ||
      checksumInfo.size < 1 || checksumInfo.size > 4096 || (checksumInfo.mode & 0o077) !== 0 ||
      identityInfo.isSymbolicLink() || !identityInfo.isFile() || identityInfo.nlink !== 1 ||
      identityInfo.size < 1 || identityInfo.size > 65536 || (identityInfo.mode & 0o077) !== 0) {
    throw new Error('privacy_recovery_bundle_ledger_artifact_invalid');
  }
  const checksumText = await readFile(checksumPath, 'utf8');
  const checksumMatch = checksumText.match(/^([a-f0-9]{64})\s+\*?([^\r\n]+)\s*$/i);
  if (!checksumMatch || checksumMatch[2] !== path.basename(ledger.relativePath)) {
    throw new Error('privacy_recovery_bundle_ledger_checksum_invalid');
  }
  const snapshot = await createPrivateArchiveSnapshot(archivePath, [ledger.digest, checksumMatch[1]]);
  let verified;
  try {
    verified = await ledgerVerifier({
      archivePath: snapshot.snapshotPath,
      identityFile: ageIdentityFile,
      includeEvents: true
    });
    if (!verified || verified.sha256?.toLowerCase() !== snapshot.digest.toLowerCase() ||
        verified.lastSequence !== parsed.ledgerWatermark ||
        verified.eventCount !== parsed.ledgerEventCount ||
        !Array.isArray(verified.events) || verified.events.length !== parsed.ledgerEventCount ||
        parsed.snapshotLedgerSequence > verified.lastSequence) {
      throw new Error('privacy_recovery_bundle_ledger_manifest_mismatch');
    }
  } finally {
    await rm(snapshot.directory, { recursive: true, force: true });
  }
  const actualDigest = snapshot.digest;
  const manifestDigest = createHash('sha256').update(manifestText, 'utf8').digest('hex');
  return Object.freeze({
    snapshotId: parsed.snapshotId,
    manifestSha256: manifestDigest,
    ledgerArchiveSha256: actualDigest,
    snapshotLedgerSequence: parsed.snapshotLedgerSequence,
    throughSequence: verified.lastSequence,
    eventCount: verified.eventCount,
    events: verified.events
  });
}

export async function verifyEncryptedBackupBundleDirectory(directory, {
  name = 'bundle',
  manifestHmacSecret,
  ageIdentityFile,
  archiveValidator = validateEncryptedArchive,
  latestOnly = false
} = {}) {
  if (!directory) return { name, status: 'not_configured', checked: 0, bundlesChecked: 0, failures: [] };
  const root = path.resolve(directory);
  let rootInfo;
  try {
    rootInfo = await lstat(root);
  } catch (error) {
    return { name, status: 'failed', checked: 0, bundlesChecked: 0, failures: [error?.code === 'ENOENT' ? 'backup_bundle_directory_missing' : 'backup_bundle_directory_unreadable'] };
  }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    return { name, status: 'failed', checked: 0, bundlesChecked: 0, failures: ['backup_bundle_directory_not_a_real_directory'] };
  }
  if (ageIdentityFile) {
    try {
      const identityInfo = await lstat(ageIdentityFile);
      if (!identityInfo.isFile() || identityInfo.isSymbolicLink()) throw new Error('backup_identity_not_a_regular_file');
    } catch (error) {
      return { name, status: 'failed', checked: 0, bundlesChecked: 0, failures: [error?.message || 'backup_identity_unreadable'] };
    }
  }
  const failures = [];
  let checked = 0;
  let cryptographicallyChecked = 0;
  let bundlesChecked = 0;
  let latest = null;
  let latestMtimeMs = null;
  const entries = await readdir(root, { withFileTypes: true });
  const bundles = [];
  for (const entry of entries) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(entry.name)) continue;
    const entryPath = path.join(root, entry.name);
    const info = await lstat(entryPath);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      failures.push('backup_bundle_snapshot_not_a_real_directory:' + entry.name);
      continue;
    }
    bundles.push({ name: entry.name, path: entryPath, mtimeMs: info.mtimeMs });
  }
  bundles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const selected = latestOnly ? bundles.slice(0, 1) : bundles;
  if (selected.length === 0 && failures.length === 0) failures.push('no_backup_bundle_found');
  for (const bundle of selected) {
    try {
      const manifestText = await verifyBundleManifest(bundle.path, { manifestHmacSecret });
      const parsed = parseV4BundleManifest(manifestText, bundle.name);
      for (const artifact of parsed.artifacts) {
        const archivePath = path.join(bundle.path, artifact.relativePath);
        const archiveDirectory = path.dirname(archivePath);
        const directoryInfo = await lstat(archiveDirectory);
        if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
          throw new Error('backup_bundle_artifact_directory_not_a_real_directory');
        }
        const checksumPath = archivePath + '.sha256';
        const [archiveInfo, checksumInfo] = await Promise.all([lstat(archivePath), lstat(checksumPath)]);
        if (archiveInfo.isSymbolicLink() || !archiveInfo.isFile()) throw new Error('backup_bundle_archive_not_a_regular_file');
        if (checksumInfo.isSymbolicLink() || !checksumInfo.isFile()) throw new Error('backup_bundle_checksum_not_a_regular_file');
        const checksumText = await readFile(checksumPath, 'utf8');
        const checksumMatch = checksumText.match(/^([a-f0-9]{64})\s+\*?([^\r\n]+)\s*$/i);
        if (!checksumMatch || checksumMatch[2] !== path.basename(artifact.relativePath)) {
          throw new Error('backup_bundle_checksum_malformed_or_filename_mismatch');
        }
        const actualDigest = await sha256File(archivePath);
        if (actualDigest.toLowerCase() !== artifact.digest.toLowerCase() ||
            actualDigest.toLowerCase() !== checksumMatch[1].toLowerCase()) {
          throw new Error('backup_bundle_artifact_checksum_mismatch:' + artifact.name);
        }
        if (ageIdentityFile) {
          await archiveValidator(archivePath, ageIdentityFile, artifact.format);
          cryptographicallyChecked += 1;
        }
        checked += 1;
      }
      bundlesChecked += 1;
      if (!latest) {
        latest = bundle.name;
        latestMtimeMs = bundle.mtimeMs;
      }
    } catch (error) {
      failures.push(bundle.name + ':' + (error?.message || 'backup_bundle_verification_failed'));
    }
  }
  const result = {
    name, status: failures.length ? 'failed' : 'verified',
    checked, bundlesChecked, failures, latest, latestMtimeMs
  };
  if (ageIdentityFile) result.cryptographicallyChecked = cryptographicallyChecked;
  return result;
}

export async function verifyConfiguredEncryptedBackups(env = process.env) {
  const bundle = await verifyEncryptedBackupBundleDirectory(env.OPS_BACKUP_BUNDLE_DIR, {
    name: 'bundle',
    manifestHmacSecret: env.BACKUP_MANIFEST_HMAC_SECRET,
    ageIdentityFile: env.AGE_IDENTITY_FILE
  });
  const legacyResults = [];
  for (const set of BACKUP_SETS) {
    legacyResults.push(await verifyEncryptedBackupDirectory(env[set.directoryEnv], {
      name: set.name,
      pattern: set.pattern,
      ageIdentityFile: env.AGE_IDENTITY_FILE
    }));
  }
  const configuredLegacy = legacyResults.filter(result => result.status !== 'not_configured');
  const status = bundle.status === 'failed' || configuredLegacy.some(result => result.status === 'failed')
    ? 'failed'
    : bundle.status === 'verified' ? 'verified'
      : configuredLegacy.length ? 'partially_configured' : 'not_configured';
  return {
    status,
    cryptographic_validation: env.AGE_IDENTITY_FILE ? 'enabled' : 'not_configured',
    manifest_authentication: env.BACKUP_MANIFEST_HMAC_SECRET ? 'enabled' : 'not_configured',
    results: [bundle, ...legacyResults]
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  verifyConfiguredEncryptedBackups()
    .then(report => {
      console.log(JSON.stringify(report, null, 2));
      if (report.status === 'failed') process.exitCode = 1;
      else if (report.status === 'partially_configured' || report.status === 'not_configured') process.exitCode = 2;
    })
    .catch(error => {
      console.error('Encrypted backup verification failed:', error?.message || 'unknown error');
      process.exitCode = 1;
    });
}
