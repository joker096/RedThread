import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { Client } from 'pg';
import { fileURLToPath } from 'node:url';
import { verifyEncryptedBackupBundleDirectory } from './verify-encrypted-backups.js';
import { Readable } from 'node:stream';
import {
  openIdentityL3Stream,
  parseIdentityL3EncryptionKeyring,
  storeIdentityL3Stream
} from '../server/identityL3Storage.js';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const backupBundleScript = path.join(scriptsDir, 'backup-bundle.sh');
const admissionScript = path.join(scriptsDir, 'privacy-recovery-admission.sh');
const restoreBundleScript = path.join(scriptsDir, 'restore-bundle.sh');
const stagingConfirmation = 'I_UNDERSTAND_THIS_IS_A_DISPOSABLE_STAGING_DATABASE';
const manifestSecret = 'backup-manifest-test-secret-at-least-32-bytes';

function run(command, args, env, timeout = 150_000) {
  const pg16Bin = '/usr/lib/postgresql/16/bin';
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, PATH: pg16Bin + ':' + (process.env.PATH || ''), ...env }
  });
  assert.equal(result.status, 0,
    result.stderr || result.stdout || (command + ' exited with ' + result.status + ' (signal ' + result.signal + ')'));
  return result;
}

const sharedGid = 65534;
const writerUid = process.getuid?.() === 0 ? sharedGid : process.getuid();
const writerPrimaryGid = process.getgid?.() === 0 ? sharedGid : process.getgid();
const sudo = process.getuid?.() === 0 ? [] : ['sudo', '-n'];

function rootRun(args) {
  return spawnSync(sudo.length ? 'sudo' : args[0], sudo.length ? ['-n', ...args] : args.slice(1), { encoding: 'utf8' });
}

function runAsWriter(command, args, env = {}, timeout = 150_000) {
  const vars = Object.entries({
    ...env,
    PATH: '/usr/lib/postgresql/16/bin:' + (env.PATH || process.env.PATH || ''),
    PRIVACY_RECOVERY_WRITER_GID: String(sharedGid)
  }).map(([key, value]) => `${key}=${value}`);
  const argv = [...sudo, 'setpriv', '--reuid', String(writerUid), '--regid', String(writerPrimaryGid),
    '--groups', String(sharedGid), '--', 'env', ...vars, command, ...args];
  const result = spawnSync(argv[0], argv.slice(1), {
    encoding: 'utf8',
    timeout,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, PATH: '/usr/lib/postgresql/16/bin:' + (process.env.PATH || '') }
  });
  assert.equal(result.status, 0,
    result.stderr || result.stdout || (command + ' exited with ' + result.status + ' (signal ' + result.signal + ')'));
  return result;
}

function runAsSnapshot(command, args, env = {}, timeout = 150_000) {
  const vars = Object.entries({
    ...env,
    PATH: '/usr/lib/postgresql/16/bin:' + (env.PATH || process.env.PATH || ''),
    PRIVACY_RECOVERY_WRITER_GID: String(sharedGid)
  }).map(([key, value]) => `${key}=${value}`);
  const argv = [...sudo, 'env', ...vars, command, ...args];
  const result = spawnSync(argv[0], argv.slice(1), {
    encoding: 'utf8',
    timeout,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, PATH: '/usr/lib/postgresql/16/bin:' + (process.env.PATH || '') }
  });
  assert.equal(result.status, 0,
    result.stderr || result.stdout || (command + ' exited with ' + result.status + ' (signal ' + result.signal + ')'));
  return result;
}

function runAsSnapshotAsync(command, args, env = {}, timeout = 150_000) {
  const vars = Object.entries({
    ...env,
    PATH: '/usr/lib/postgresql/16/bin:' + (env.PATH || process.env.PATH || ''),
    PRIVACY_RECOVERY_WRITER_GID: String(sharedGid)
  }).map(([key, value]) => `${key}=${value}`);
  const argv = [...sudo, 'env', ...vars, command, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      env: { ...process.env, PATH: '/usr/lib/postgresql/16/bin:' + (process.env.PATH || '') },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      if (status !== 0) {
        reject(new Error(stderr || stdout ||
          (command + ' exited with ' + status + ' (signal ' + signal + ')')));
        return;
      }
      resolve({ status, stdout, stderr });
    });
  });
}

async function waitForDirectoryEntriesToDisappear(directory, prefix, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const remaining = (await readdir(directory)).filter(name => name.startsWith(prefix));
    if (remaining.length === 0) return;
    if (Date.now() >= deadline) {
      assert.deepEqual(remaining, [],
        'temporary plaintext staging files must be removed after the read stream closes');
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function databaseUrl(databaseName, roleName, password) {
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = '/' + databaseName;
  if (roleName) url.username = roleName;
  if (password) url.password = password;
  return url.toString();
}

function quoteLiteral(value) {
  return "'" + value.replaceAll("'", "''") + "'";
}

function commandAvailable(command) {
  return spawnSync('bash', ['-lc', 'command -v ' + command], { encoding: 'utf8' }).status === 0;
}

test('bundle restore pins every child restore snapshot to the authenticated manifest digest', async () => {
  const [bundle, postgres, media] = await Promise.all([
    readFile(restoreBundleScript, 'utf8'),
    readFile(path.join(scriptsDir, 'restore-postgres.sh'), 'utf8'),
    readFile(path.join(scriptsDir, 'restore-private-media.sh'), 'utf8')
  ]);
  assert.match(bundle, /RESTORE_EXPECTED_ARCHIVE_SHA256="\$POSTGRES_SHA256"/);
  assert.match(bundle, /local expected_digest="\$2"/);
  assert.match(bundle, /RESTORE_EXPECTED_ARCHIVE_SHA256="\$expected_digest"/);
  assert.match(bundle, /restore_volume "\$BUNDLE_DIR\/\$PHOTO_ARCHIVE" "\$PHOTO_SHA256"/);
  assert.match(bundle, /restore_volume "\$BUNDLE_DIR\/\$VOICE_ARCHIVE" "\$VOICE_SHA256"/);
  assert.match(bundle, /restore_volume "\$BUNDLE_DIR\/\$L3_ARCHIVE" "\$L3_SHA256"/);
  assert.match(bundle, /RESTORE_EXPECTED_ARCHIVE_SHA256="\$MEDIA_SHA256"/);
  assert.match(postgres, /PostgreSQL archive does not match the authenticated bundle manifest/);
  assert.match(media, /private media archive does not match the authenticated bundle manifest/);
});

test('PostgreSQL backup and restore never replay source tablespace assignments', async () => {
  const [backup, restore] = await Promise.all([
    readFile(path.join(scriptsDir, 'backup-postgres.sh'), 'utf8'),
    readFile(path.join(scriptsDir, 'restore-postgres.sh'), 'utf8')
  ]);
  assert.match(backup, /^pg_dump .*--no-tablespaces \\/m,
    'the archive must not retain source tablespace locations');
  assert.match(restore, /^\s*\|\s*pg_restore\b.*--no-tablespaces/m,
    'restore must independently suppress tablespace creation/selection');
});

test('backup artifact pair restores PostgreSQL and private media into isolated staging', {
  skip: !process.env.DATABASE_URL ? 'DATABASE_URL is not configured'
    : (!commandAvailable('age') || !commandAvailable('age-keygen') || !commandAvailable('tar')
      ? 'age, age-keygen and tar are required for the real coordinated restore drill'
      : false),
  timeout: 180_000
}, async () => {
  const suffix = process.pid + '_' + Date.now();
  const snapshotId = 'ci_' + suffix;
  const sourceDatabase = 'vow_bundle_src_' + suffix;
  const targetDatabase = 'vow_restore_dst_' + suffix;
  const ownerRole = 'vow_restore_owner_' + suffix;
  const restoreRole = 'vow_restore_login_' + suffix;
  const restorePassword = 'BundleRestore-' + suffix + '-Aa1!';
  const sourceUrl = databaseUrl(sourceDatabase);
  const targetUrl = databaseUrl(targetDatabase, restoreRole, restorePassword);
  const targetAdminUrl = databaseUrl(targetDatabase);
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'vow-coordinated-backup-'));
  const backupRoot = path.join(temporaryRoot, 'bundles');
  const fakeBin = path.join(temporaryRoot, 'fake-bin');
  const photoRoot = path.join(temporaryRoot, 'private-photos');
  const voiceRoot = path.join(temporaryRoot, 'private-voice-intros');
  const l3Root = path.join(temporaryRoot, 'private-identity-l3');
  const restoredMediaParent = path.join(temporaryRoot, 'restored');
  const restoredMedia = path.join(restoredMediaParent, 'private-volumes');
  const identityFile = path.join(temporaryRoot, 'age-identity.txt');
  const lockDir = path.join(temporaryRoot, 'admission');
  const lockFile = path.join(lockDir, 'writers.lock');
  const drainFile = path.join(temporaryRoot, 'drain');
  const resumeFile = path.join(temporaryRoot, 'resume');
  const admin = new Client({ connectionString: process.env.DATABASE_URL });
  const ledgerSecret = 'bundle-ledger-test-secret-at-least-32-bytes';
  const ledgerEvent = {
    sequence: 1,
    event_id: randomUUID(),
    schema_version: 1,
    event_type: 'account_erasure_requested',
    subject_ref: 'a'.repeat(64),
    occurred_at: '2026-11-29T12:00:00.000Z',
    received_at: '2026-11-29T12:00:01.000Z'
  };
  const ledgerServer = createServer((request, response) => {
    const timestamp = request.headers['x-ledger-timestamp'];
    const signature = request.headers['x-ledger-signature'];
    const signedPath = 'GET\n' + request.url;
    const expected = createHmac('sha256', ledgerSecret)
      .update(String(timestamp) + '.' + signedPath).digest('hex');
    if (request.method !== 'GET' || request.url?.startsWith('/v1/events?') !== true ||
        typeof timestamp !== 'string' || signature !== expected) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const requestUrl = new URL(request.url, 'http://127.0.0.1');
    const after = Number(requestUrl.searchParams.get('after') || 0);
    const events = after < ledgerEvent.sequence ? [ledgerEvent] : [];
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      events,
      watermark: ledgerEvent.sequence,
      next_after: events.length ? ledgerEvent.sequence : after
    }));
  });
  let ledgerServerStarted = false;
  let adminConnected = false;
  let sourceCreated = false;
  let targetCreated = false;
  let ownerRoleCreated = false;
  let restoreRoleCreated = false;
  let source;
  let target;

  try {
    run('age-keygen', ['-o', identityFile], {});
    await chmod(identityFile, 0o600);
    const identity = await readFile(identityFile, 'utf8');
    const recipient = identity.match(/^# public key: (age1[0-9a-z]+)$/m)?.[1];
    assert.ok(recipient, 'age-keygen must produce an age recipient');

    await writeFile(drainFile, '#!/usr/bin/env bash\nset -eu\nexit 0\n');
    await chmod(drainFile, 0o700);
    await writeFile(resumeFile, '#!/usr/bin/env bash\nset -eu\nexit 0\n');
    await chmod(resumeFile, 0o700);
    await mkdir(fakeBin, { mode: 0o755 });
    await writeFile(path.join(fakeBin, 'mountpoint'), '#!/usr/bin/env bash\nset -eu\n[[ "${1:-}" == "-q" ]] && shift\n[[ "${1:-}" == "--" ]] && shift\n[[ -d "${1:-}" ]]\n');
    await chmod(path.join(fakeBin, 'mountpoint'), 0o755);
    await mkdir(backupRoot, { mode: 0o700 });
    const retentionLockCreate = rootRun(['install', '-o', '0', '-g', String(sharedGid), '-m', '0640', '/dev/null', path.join(backupRoot, '.bundle-retention.lock')]);
    assert.equal(retentionLockCreate.status, 0, retentionLockCreate.stderr);
    await mkdir(photoRoot, { mode: 0o700 });
    await mkdir(voiceRoot, { mode: 0o700 });
    await mkdir(l3Root, { mode: 0o700 });
    await mkdir(restoredMediaParent, { mode: 0o700 });
    const lockDirCreate = rootRun(['install', '-d', '-o', '0', '-g', String(sharedGid), '-m', '2750', lockDir]);
    assert.equal(lockDirCreate.status, 0, lockDirCreate.stderr);
    const lockCreate = rootRun(['install', '-o', '0', '-g', String(sharedGid), '-m', '0640', '/dev/null', lockFile]);
    assert.equal(lockCreate.status, 0, lockCreate.stderr);
    const drainOwner = rootRun(['chown', '0:0', drainFile]);
    assert.equal(drainOwner.status, 0, drainOwner.stderr);
    const drainMode = rootRun(['chmod', '0755', drainFile]);
    assert.equal(drainMode.status, 0, drainMode.stderr);
    const resumeOwner = rootRun(['chown', '0:0', resumeFile]);
    assert.equal(resumeOwner.status, 0, resumeOwner.stderr);
    const resumeMode = rootRun(['chmod', '0755', resumeFile]);
    assert.equal(resumeMode.status, 0, resumeMode.stderr);
    if (process.getuid?.() === 0) {
      const rootMode = rootRun(['chmod', '0711', temporaryRoot]);
      assert.equal(rootMode.status, 0, rootMode.stderr);
    }
    const photoFixture = Buffer.from('synthetic-private-photo-fixture');
    const voiceFixture = Buffer.from([0, 1, 2, 3, 127, 128, 254, 255]);
    const legacyL3Fixture = Buffer.from('synthetic legacy VOWL3V2 encrypted identity fixture');
    const oldVersionedL3Fixture = Buffer.from('synthetic retained VOWL3V3 old-key identity fixture');
    const activeVersionedL3Fixture = Buffer.from('synthetic VOWL3V3 active-key identity fixture');
    const l3LegacyKey = '8f'.repeat(32);
    const l3OldVersionedKey = 'a1'.repeat(32);
    const l3ActiveVersionedKey = 'b2'.repeat(32);
    const l3OldKeyring = parseIdentityL3EncryptionKeyring({
      keyringValue: JSON.stringify({ l3_2026_01: l3OldVersionedKey, l3_2026_12: l3ActiveVersionedKey }),
      activeKeyId: 'l3_2026_01',
      legacyKeyValue: l3LegacyKey
    });
    const l3ActiveKeyring = parseIdentityL3EncryptionKeyring({
      keyringValue: JSON.stringify({ l3_2026_01: l3OldVersionedKey, l3_2026_12: l3ActiveVersionedKey }),
      activeKeyId: 'l3_2026_12',
      legacyKeyValue: l3LegacyKey
    });
    await writeFile(path.join(photoRoot, 'photo-fixture.bin'), photoFixture, { mode: 0o600 });
    await writeFile(path.join(voiceRoot, 'voice-fixture.bin'), voiceFixture, { mode: 0o600 });
    const legacyL3Object = await storeIdentityL3Stream({
      source: Readable.from([legacyL3Fixture]), root: l3Root, key: l3LegacyKey
    });
    const oldVersionedL3Object = await storeIdentityL3Stream({
      source: Readable.from([oldVersionedL3Fixture]), root: l3Root, key: l3OldKeyring
    });
    const activeVersionedL3Object = await storeIdentityL3Stream({
      source: Readable.from([activeVersionedL3Fixture]), root: l3Root, key: l3ActiveKeyring
    });
    for (const target of [backupRoot, restoredMediaParent]) {
      const owner = rootRun(['chown', `${writerUid}:${sharedGid}`, target]);
      assert.equal(owner.status, 0, owner.stderr);
    }
    for (const root of [photoRoot, voiceRoot, l3Root]) {
      const mediaOwner = rootRun(['chown', '-R', `${writerUid}:${sharedGid}`, root]);
      assert.equal(mediaOwner.status, 0, mediaOwner.stderr);
    }

    await new Promise((resolve, reject) => {
      ledgerServer.once('error', reject);
      ledgerServer.listen(0, '127.0.0.1', resolve);
    });
    ledgerServerStarted = true;
    const ledgerAddress = ledgerServer.address();
    assert.ok(ledgerAddress && typeof ledgerAddress !== 'string');
    const ledgerUrl = 'http://127.0.0.1:' + ledgerAddress.port;

    await admin.connect();
    adminConnected = true;
    await admin.query('CREATE DATABASE "' + sourceDatabase + '"');
    sourceCreated = true;
    await admin.query('CREATE ROLE "' + ownerRole + '" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS');
    ownerRoleCreated = true;
    await admin.query('CREATE ROLE "' + restoreRole + '" LOGIN PASSWORD ' + quoteLiteral(restorePassword) + ' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS');
    restoreRoleCreated = true;
    await admin.query('GRANT "' + ownerRole + '" TO "' + restoreRole + '" WITH INHERIT FALSE, SET TRUE');
    await admin.query('CREATE DATABASE "' + targetDatabase + '" OWNER "' + ownerRole + '"');
    targetCreated = true;
    await admin.query('REVOKE TEMPORARY ON DATABASE "' + targetDatabase + '" FROM PUBLIC');
    await admin.query('GRANT CONNECT ON DATABASE "' + targetDatabase + '" TO "' + restoreRole + '"');

    source = new Client({ connectionString: sourceUrl });
    await source.connect();
    await source.query('CREATE TABLE coordinated_restore_fixture (id integer PRIMARY KEY, payload text NOT NULL)');
    await source.query(
      'INSERT INTO coordinated_restore_fixture (id, payload) VALUES ($1, $2), ($3, $4)',
      [1, 'database-fixture-one', 2, 'database-fixture-two']
    );
    // The backup-boundary preflight deliberately requires these privacy
    // tables; this fixture database models a fully drained, migrated source.
    await source.query('CREATE TABLE privacy_recovery_ledger_intents (event_id uuid PRIMARY KEY)');
    await source.query('CREATE TABLE privacy_recovery_ledger_outbox (event_id uuid PRIMARY KEY, status text NOT NULL, ledger_sequence bigint)');
    await source.query('CREATE TABLE privacy_recovery_operations (operation_id uuid PRIMARY KEY, status text NOT NULL, ledger_sequence bigint)');
    await source.query('CREATE TABLE gift_address_drafts (id uuid PRIMARY KEY, expires_at timestamptz NOT NULL)');
    await source.query('CREATE TABLE provider_verification_documents (id uuid PRIMARY KEY)');
    await source.end();
    source = undefined;

    await runAsSnapshotAsync('bash', [admissionScript, 'snapshot', '--', 'bash', backupBundleScript], {
      DATABASE_URL: sourceUrl,
      PATH: fakeBin + ':/usr/lib/postgresql/16/bin:' + (process.env.PATH || ''),
      PHOTO_STORAGE_DIR: photoRoot,
      VOICE_INTRO_STORAGE_DIR: voiceRoot,
      IDENTITY_L3_STORAGE_DIR: l3Root,
      BACKUP_AGE_RECIPIENT: recipient,
      BACKUP_DIR: backupRoot,
      BACKUP_SNAPSHOT_ID: snapshotId,
      BACKUP_RETENTION_DAYS: '30',
      PRIVACY_RECOVERY_WRITER_LOCK_FILE: lockFile,
      PRIVACY_RECOVERY_DRAIN_EXECUTABLE: drainFile,
      PRIVACY_RECOVERY_RESUME_EXECUTABLE: resumeFile,
      NODE_ENV: 'test',
      PRIVACY_RECOVERY_LEDGER_URL: ledgerUrl,
      PRIVACY_RECOVERY_LEDGER_HMAC_SECRET: ledgerSecret,
      PRIVACY_LEDGER_AGE_RECIPIENT: recipient,
      BACKUP_MANIFEST_HMAC_SECRET: manifestSecret
    });
    const bundleDir = path.join(backupRoot, snapshotId);
    const bundleOwner = rootRun(['chown', '-R', `${writerUid}:${sharedGid}`, bundleDir]);
    assert.equal(bundleOwner.status, 0, bundleOwner.stderr);
    const manifest = await readFile(path.join(bundleDir, 'manifest.txt'), 'utf8');
    assert.ok(manifest.includes('format=vow-backup-bundle-v5'));
    assert.ok(manifest.includes('snapshot_id=' + snapshotId));
    assert.ok(manifest.includes('snapshot_consistency=writer_quiesced'));
    assert.ok(manifest.includes('privacy_ledger_watermark=1'));
    assert.ok(manifest.includes('privacy_ledger_event_count=1'));
    assert.ok(manifest.includes('privacy_ledger_snapshot_sequence=0'),
      'the snapshot sequence must reflect the PostgreSQL ACK/applied boundary, not the later full export watermark');
    const ledgerArchive = manifest.match(/^privacy_ledger_archive=(.+)$/m)?.[1];
    assert.ok(ledgerArchive);
    assert.ok((await readFile(path.join(bundleDir, ledgerArchive))).length > 0,
      'the encrypted external Ledger export must be part of the same bundle');
    const markerExists = rootRun(['test', '-e', lockFile + '.maintenance']);
    assert.notEqual(markerExists.status, 0,
      'successful snapshot capture must reopen writer admission only after all artifacts are complete');
    assert.ok(manifest.includes('postgres_archive=postgres/vow-postgres-' + snapshotId + '.dump.age'));
    assert.ok(manifest.includes('private_photo_archive=private-photo/vow-private-media-' + snapshotId + '.tar.age'));
    assert.ok(manifest.includes('private_voice_intro_archive=private-voice-intro/vow-private-media-' + snapshotId + '.tar.age'));
    assert.ok(manifest.includes('identity_l3_archive=identity-l3/vow-private-media-' + snapshotId + '.tar.age'));
    assert.ok((await readFile(path.join(bundleDir, 'manifest.sha256'), 'utf8')).includes('manifest.txt'));
    const bundleVerification = await verifyEncryptedBackupBundleDirectory(backupRoot, {
      manifestHmacSecret: manifestSecret
    });
    assert.equal(bundleVerification.status, 'verified', bundleVerification.failures?.join(', '));
    assert.equal(bundleVerification.checked, 5,
      'the bundle verifier must validate portable checksum sidecars for all five artifacts');

    runAsSnapshot('bash', [restoreBundleScript], {
      BACKUP_BUNDLE_DIR: bundleDir,
      AGE_IDENTITY_FILE: identityFile,
      RESTORE_DATABASE_URL: targetUrl,
      RESTORE_CONFIRM_STAGING: stagingConfirmation,
      RESTORE_OWNER_ROLE: ownerRole,
      RESTORE_DESTINATION: restoredMedia,
      BACKUP_MANIFEST_HMAC_SECRET: manifestSecret
    });
    const restoreMarker = path.join(restoredMedia, '.vow-restore-pending');
    const markerCheck = rootRun(['test', '-f', restoreMarker]);
    assert.equal(markerCheck.status, 0, markerCheck.stderr,
      'the root-owned staging marker must remain present until privacy reconciliation');
    const markerMode = rootRun(['stat', '-c', '%a', restoreMarker]);
    assert.equal(markerMode.status, 0, markerMode.stderr);
    assert.equal(markerMode.stdout.trim(), '600', 'the staging marker must remain private');
    for (const volume of ['private-photo', 'private-voice-intro', 'identity-l3']) {
      const volumeMarker = rootRun(['test', '!', '-e', path.join(restoredMedia, volume, '.vow-restore-pending')]);
      assert.equal(volumeMarker.status, 0, volumeMarker.stderr,
        'only the bundle root may retain the activation marker; media inventories must contain only actual objects');
    }

    target = new Client({ connectionString: targetAdminUrl });
    await target.connect();
    const rows = await target.query('SELECT id, payload FROM coordinated_restore_fixture ORDER BY id');
    assert.deepEqual(rows.rows, [
      { id: 1, payload: 'database-fixture-one' },
      { id: 2, payload: 'database-fixture-two' }
    ]);
    const ledgerDigest = manifest.match(/^privacy_ledger_sha256=(.+)$/m)?.[1];
    const snapshotSequence = Number(manifest.match(/^privacy_ledger_snapshot_sequence=(.+)$/m)?.[1]);
    const ledgerWatermark = Number(manifest.match(/^privacy_ledger_watermark=(.+)$/m)?.[1]);
    const ledgerEventCount = Number(manifest.match(/^privacy_ledger_event_count=(.+)$/m)?.[1]);
    const restoreImport = await target.query(
      `SELECT snapshot_id, manifest_sha256, ledger_archive_sha256,
              snapshot_ledger_sequence, through_sequence, event_count
         FROM privacy_recovery_restore_imports`
    );
    assert.deepEqual(restoreImport.rows, [{
      snapshot_id: snapshotId,
      manifest_sha256: createHash('sha256').update(manifest).digest('hex'),
      ledger_archive_sha256: ledgerDigest,
      snapshot_ledger_sequence: String(snapshotSequence),
      through_sequence: String(ledgerWatermark),
      event_count: ledgerEventCount
    }], 'restore-bundle must durably bind the restored PostgreSQL snapshot to the authenticated v5 manifest before replay staging');

    await target.query('BEGIN');
    try {
      for (const [savepoint, sql] of [
        ['restore_marker_update', 'UPDATE privacy_recovery_restore_imports SET manifest_sha256 = manifest_sha256'],
        ['restore_marker_delete', 'DELETE FROM privacy_recovery_restore_imports'],
        ['restore_marker_truncate', 'TRUNCATE TABLE privacy_recovery_restore_imports']
      ]) {
        await target.query('SAVEPOINT ' + savepoint);
        await assert.rejects(target.query(sql), error => error.code === '55000');
        await target.query('ROLLBACK TO SAVEPOINT ' + savepoint);
        await target.query('RELEASE SAVEPOINT ' + savepoint);
      }
    } finally {
      await target.query('ROLLBACK').catch(() => {});
    }

    const owner = await target.query(
      'SELECT r.rolname, r.rolcanlogin, c.relowner = r.oid AS owns_fixture ' +
      'FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace ' +
      'WHERE r.rolname = $1 AND n.nspname = \'public\' AND c.relname = \'coordinated_restore_fixture\'',
      [ownerRole]
    );
    assert.deepEqual(owner.rows, [{ rolname: ownerRole, rolcanlogin: false, owns_fixture: true }]);
    await target.end();
    target = undefined;

    const restoredPhoto = rootRun(['cmp', '--', path.join(photoRoot, 'photo-fixture.bin'), path.join(restoredMedia, 'private-photo', 'photo-fixture.bin')]);
    assert.equal(restoredPhoto.status, 0, restoredPhoto.stderr,
      'restored photo bytes must match the private source fixture');
    const restoredVoice = rootRun(['cmp', '--', path.join(voiceRoot, 'voice-fixture.bin'), path.join(restoredMedia, 'private-voice-intro', 'voice-fixture.bin')]);
    assert.equal(restoredVoice.status, 0, restoredVoice.stderr,
      'restored voice bytes must match the private source fixture');
    const restoredL3Root = path.join(restoredMedia, 'identity-l3');
    const restoredL3Scratch = path.join(temporaryRoot, 'restored-l3-scratch');
    await mkdir(restoredL3Scratch, { mode: 0o700 });
    const copyRestoredL3 = rootRun(['cp', '-a', '--', restoredL3Root + '/.', restoredL3Scratch + '/']);
    assert.equal(copyRestoredL3.status, 0, copyRestoredL3.stderr);
    const ownRestoredL3 = rootRun(['chown', '-R', `${writerUid}:${writerPrimaryGid}`, restoredL3Scratch]);
    assert.equal(ownRestoredL3.status, 0, ownRestoredL3.stderr);
    const restoredL3Cases = [
      [legacyL3Object.objectKey, l3ActiveKeyring, legacyL3Fixture, 'legacy VOWL3V2 key'],
      [oldVersionedL3Object.objectKey, l3ActiveKeyring, oldVersionedL3Fixture, 'retained VOWL3V3 key ID'],
      [activeVersionedL3Object.objectKey, l3ActiveKeyring, activeVersionedL3Fixture, 'active VOWL3V3 key ID']
    ];
    for (const [objectKey, key, expectedPlaintext, description] of restoredL3Cases) {
      const decrypted = await openIdentityL3Stream({
        objectKey, root: restoredL3Scratch, tempRoot: restoredL3Scratch, key
      });
      const chunks = [];
      for await (const chunk of decrypted) chunks.push(chunk);
      // openIdentityL3Stream removes its private plaintext scratch file on the
      // read stream's close event; wait for that cleanup before inventorying
      // the dedicated scratch directory.
      if (!decrypted.closed) {
        await new Promise(resolve => decrypted.once('close', resolve));
      }
      // The close listener starts an asynchronous unlink; close itself does not
      // mean the directory entry has already disappeared.
      await waitForDirectoryEntriesToDisappear(restoredL3Scratch, '.decrypt-');
      assert.deepEqual(Buffer.concat(chunks), expectedPlaintext,
        'restored L3 object must authenticate and decrypt using its retained ' + description);
    }
    assert.deepEqual(
      (await readdir(restoredL3Scratch)).sort(),

      [legacyL3Object.objectKey, oldVersionedL3Object.objectKey, activeVersionedL3Object.objectKey].sort(),
      'restored L3 archive must contain the exact three authenticated synthetic objects'
    );
    const finalMarker = rootRun(['cat', path.join(restoredMedia, '.vow-restore-pending')]);
    assert.equal(finalMarker.status, 0, finalMarker.stderr);
    assert.equal(finalMarker.stdout, '',
      'the multi-volume restore root must remain blocked pending privacy reconciliation');
  } finally {
    if (source) await source.end().catch(() => {});
    if (target) await target.end().catch(() => {});
    if (adminConnected) {
      if (targetCreated) await admin.query('DROP DATABASE IF EXISTS "' + targetDatabase + '" WITH (FORCE)').catch(() => {});
      if (sourceCreated) await admin.query('DROP DATABASE IF EXISTS "' + sourceDatabase + '" WITH (FORCE)').catch(() => {});
      if (restoreRoleCreated) await admin.query('REVOKE "' + ownerRole + '" FROM "' + restoreRole + '"').catch(() => {});
      if (restoreRoleCreated) await admin.query('DROP ROLE IF EXISTS "' + restoreRole + '"').catch(() => {});
      if (ownerRoleCreated) await admin.query('DROP ROLE IF EXISTS "' + ownerRole + '"').catch(() => {});
      await admin.end().catch(() => {});
    }
    rootRun(['rm', '-rf', '--', temporaryRoot]);
    if (ledgerServerStarted) await new Promise(resolve => ledgerServer.close(resolve));
  }
});


test('coordinated restore rejects a tampered encrypted artifact before opening staging targets', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-tamper-'));
  const bundleDir = path.join(temporaryRoot, 'bundle');
  await writeFile(path.join(temporaryRoot, '.bundle-retention.lock'), '', { mode: 0o600 });
  const identityFile = path.join(temporaryRoot, 'age-identity.txt');
  const postgresDir = path.join(bundleDir, 'postgres');
  const mediaDir = path.join(bundleDir, 'private-media');
  const postgresName = 'vow-postgres-tamper_fixture.dump.age';
  const mediaName = 'vow-private-media-tamper_fixture.tar.age';
  const postgresPath = path.join(postgresDir, postgresName);
  const mediaPath = path.join(mediaDir, mediaName);
  const destination = path.join(temporaryRoot, 'restore-target');
  try {
    await mkdir(postgresDir, { recursive: true, mode: 0o700 });
    await mkdir(mediaDir, { recursive: true, mode: 0o700 });
    await writeFile(identityFile, 'synthetic-age-identity', { mode: 0o600 });
    await writeFile(postgresPath, 'original-encrypted-postgres-fixture', { mode: 0o600 });
    await writeFile(mediaPath, 'original-encrypted-media-fixture', { mode: 0o600 });
    const postgresDigest = createHash('sha256').update(await readFile(postgresPath)).digest('hex');
    const mediaDigest = createHash('sha256').update(await readFile(mediaPath)).digest('hex');
    await writeFile(postgresPath + '.sha256', postgresDigest + '  ' + postgresName + '\n', { mode: 0o600 });
    await writeFile(mediaPath + '.sha256', mediaDigest + '  ' + mediaName + '\n', { mode: 0o600 });
    const manifest = [
      'format=vow-backup-bundle-v2',
      'snapshot_id=tamper_fixture',
      'snapshot_consistency=best_effort_non_atomic',
      'postgres_archive=postgres/' + postgresName,
      'postgres_sha256=' + postgresDigest,
      'private_media_archive=private-media/' + mediaName,
      'private_media_sha256=' + mediaDigest,
      ''
    ].join('\n');
    await writeFile(path.join(bundleDir, 'manifest.txt'), manifest, { mode: 0o600 });
    const manifestDigest = createHash('sha256').update(manifest).digest('hex');
    await writeFile(path.join(bundleDir, 'manifest.sha256'), manifestDigest + '  manifest.txt\n', { mode: 0o600 });

    // Simulate corruption after the signed-off bundle manifest was produced.
    await writeFile(postgresPath, 'tampered-encrypted-postgres-fixture', { mode: 0o600 });
    const result = spawnSync('bash', [restoreBundleScript], {
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        ...process.env,
        BACKUP_BUNDLE_DIR: bundleDir,
        AGE_IDENTITY_FILE: identityFile,
        RESTORE_DATABASE_URL: 'postgres://restore.invalid/never_opened',
        RESTORE_CONFIRM_STAGING: stagingConfirmation,
        RESTORE_OWNER_ROLE: 'vow_restore_owner_tamper',
        RESTORE_DESTINATION: destination
      }
    });
    assert.notEqual(result.status, 0, 'restore must fail closed for a modified archive');
    assert.match(result.stderr, /checksum does not match its manifest/);
    await assert.rejects(readFile(path.join(destination, '.vow-restore-pending')));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});


test('v4 restore rejects a modified photo voice or L3 artifact before touching staging targets', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-v4-media-tamper-'));
  const bundleDir = path.join(temporaryRoot, 'bundle');
  await writeFile(path.join(temporaryRoot, '.bundle-retention.lock'), '', { mode: 0o600 });
  const identityFile = path.join(temporaryRoot, 'age-identity.txt');
  const postgresDir = path.join(bundleDir, 'postgres');
  const photoDir = path.join(bundleDir, 'private-photo');
  const voiceDir = path.join(bundleDir, 'private-voice-intro');
  const l3Dir = path.join(bundleDir, 'identity-l3');
  const ledgerDir = path.join(bundleDir, 'privacy-ledger');
  const postgresName = 'vow-postgres-v4_media_tamper.dump.age';
  const mediaName = 'vow-private-media-v4_media_tamper.tar.age';
  const ledgerName = 'vow-privacy-ledger-20261129T120000Z-seq-1-11111111-1111-4111-8111-111111111111.ndjson.age';
  const photoPath = path.join(photoDir, mediaName);
  const voicePath = path.join(voiceDir, mediaName);
  const l3Path = path.join(l3Dir, mediaName);
  const destination = path.join(temporaryRoot, 'restore-target');
  try {
    for (const dir of [postgresDir, photoDir, voiceDir, l3Dir, ledgerDir]) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
    }
    await writeFile(identityFile, 'synthetic-age-identity', { mode: 0o600 });
    const postgresPath = path.join(postgresDir, postgresName);
    const ledgerPath = path.join(ledgerDir, ledgerName);
    await writeFile(postgresPath, 'postgres-archive');
    await writeFile(photoPath, 'photo-archive');
    await writeFile(voicePath, 'voice-archive');
    await writeFile(l3Path, 'l3-archive');
    await writeFile(ledgerPath, 'ledger-archive');
    const digest = async file => createHash('sha256').update(await readFile(file)).digest('hex');
    const postgresDigest = await digest(postgresPath);
    const photoDigest = await digest(photoPath);
    const voiceDigest = await digest(voicePath);
    const l3Digest = await digest(l3Path);
    const ledgerDigest = await digest(ledgerPath);
    for (const [file, fileDigest] of [
      [postgresPath, postgresDigest], [photoPath, photoDigest], [voicePath, voiceDigest],
      [l3Path, l3Digest], [ledgerPath, ledgerDigest]
    ]) {
      await writeFile(file + '.sha256', fileDigest + '  ' + path.basename(file) + '\n');
    }
    const manifest = [
      'format=vow-backup-bundle-v4',
      'snapshot_id=v4_media_tamper',
      'snapshot_consistency=writer_quiesced',
      'postgres_archive=postgres/' + postgresName,
      'postgres_sha256=' + postgresDigest,
      'private_photo_archive=private-photo/' + mediaName,
      'private_photo_sha256=' + photoDigest,
      'private_voice_intro_archive=private-voice-intro/' + mediaName,
      'private_voice_intro_sha256=' + voiceDigest,
      'identity_l3_archive=identity-l3/' + mediaName,
      'identity_l3_sha256=' + l3Digest,
      'privacy_ledger_archive=privacy-ledger/' + ledgerName,
      'privacy_ledger_sha256=' + ledgerDigest,
      'privacy_ledger_watermark=1',
      'privacy_ledger_event_count=1',
      ''
    ].join('\n');
    await writeFile(path.join(bundleDir, 'manifest.txt'), manifest, { mode: 0o600 });
    const hmac = createHmac('sha256', manifestSecret).update(manifest).digest('hex') + '\n';
    await writeFile(path.join(bundleDir, 'manifest.hmac'), hmac, { mode: 0o600 });
    const manifestDigest = createHash('sha256').update(manifest).digest('hex');
    const hmacDigest = createHash('sha256').update(hmac).digest('hex');
    await writeFile(path.join(bundleDir, 'manifest.sha256'),
      manifestDigest + '  manifest.txt\n' + hmacDigest + '  manifest.hmac\n', { mode: 0o600 });

    await writeFile(voicePath, 'tampered voice archive');
    const result = spawnSync('bash', [restoreBundleScript], {
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        ...process.env,
        BACKUP_BUNDLE_DIR: bundleDir,
        AGE_IDENTITY_FILE: identityFile,
        RESTORE_DATABASE_URL: 'postgres://restore.invalid/never_opened',
        RESTORE_CONFIRM_STAGING: stagingConfirmation,
        RESTORE_OWNER_ROLE: 'vow_restore_owner_v4_media_tamper',
        RESTORE_DESTINATION: destination,
        BACKUP_MANIFEST_HMAC_SECRET: manifestSecret
      }
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /private-media bundle artifact checksum does not match/);
    await assert.rejects(readFile(destination));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test('coordinated restore rejects a tampered bundled Privacy Ledger export before staging restore', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-ledger-tamper-'));
  const bundleDir = path.join(temporaryRoot, 'bundle');
  await writeFile(path.join(temporaryRoot, '.bundle-retention.lock'), '', { mode: 0o600 });
  const identityFile = path.join(temporaryRoot, 'age-identity.txt');
  const postgresDir = path.join(bundleDir, 'postgres');
  const mediaDir = path.join(bundleDir, 'private-media');
  const ledgerDir = path.join(bundleDir, 'privacy-ledger');
  const postgresName = 'vow-postgres-ledger_tamper.dump.age';
  const mediaName = 'vow-private-media-ledger_tamper.tar.age';
  const ledgerName = 'vow-privacy-ledger-20261129T120000Z-seq-1-11111111-1111-4111-8111-111111111111.ndjson.age';
  const postgresPath = path.join(postgresDir, postgresName);
  const mediaPath = path.join(mediaDir, mediaName);
  const ledgerPath = path.join(ledgerDir, ledgerName);
  const destination = path.join(temporaryRoot, 'restore-target');
  try {
    await mkdir(postgresDir, { recursive: true, mode: 0o700 });
    await mkdir(mediaDir, { recursive: true, mode: 0o700 });
    await mkdir(ledgerDir, { recursive: true, mode: 0o700 });
    await writeFile(identityFile, 'synthetic-age-identity', { mode: 0o600 });
    await writeFile(postgresPath, 'synthetic-encrypted-postgres');
    await writeFile(mediaPath, 'synthetic-encrypted-media');
    await writeFile(ledgerPath, 'synthetic-encrypted-ledger');
    const postgresDigest = createHash('sha256').update(await readFile(postgresPath)).digest('hex');
    const mediaDigest = createHash('sha256').update(await readFile(mediaPath)).digest('hex');
    const ledgerDigest = createHash('sha256').update(await readFile(ledgerPath)).digest('hex');
    await writeFile(postgresPath + '.sha256', postgresDigest + '  ' + postgresName + '\n');
    await writeFile(mediaPath + '.sha256', mediaDigest + '  ' + mediaName + '\n');
    await writeFile(ledgerPath + '.sha256', ledgerDigest + '  ' + ledgerName + '\n');
    const manifest = [
      'format=vow-backup-bundle-v3',
      'snapshot_id=ledger_tamper',
      'snapshot_consistency=writer_quiesced',
      'postgres_archive=postgres/' + postgresName,
      'postgres_sha256=' + postgresDigest,
      'private_media_archive=private-media/' + mediaName,
      'private_media_sha256=' + mediaDigest,
      'privacy_ledger_archive=privacy-ledger/' + ledgerName,
      'privacy_ledger_sha256=' + ledgerDigest,
      'privacy_ledger_watermark=1',
      'privacy_ledger_event_count=1',
      ''
    ].join('\n');
    await writeFile(path.join(bundleDir, 'manifest.txt'), manifest, { mode: 0o600 });
    const manifestHmac = createHmac('sha256', manifestSecret).update(manifest).digest('hex') + '\n';
    await writeFile(path.join(bundleDir, 'manifest.hmac'), manifestHmac, { mode: 0o600 });
    const manifestDigest = createHash('sha256').update(manifest).digest('hex');
    const hmacDigest = createHash('sha256').update(manifestHmac).digest('hex');
    await writeFile(path.join(bundleDir, 'manifest.sha256'),
      manifestDigest + '  manifest.txt\n' + hmacDigest + '  manifest.hmac\n', { mode: 0o600 });

    await writeFile(ledgerPath, 'tampered-encrypted-ledger');
    const result = spawnSync('bash', [restoreBundleScript], {
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        ...process.env,
        BACKUP_BUNDLE_DIR: bundleDir,
        AGE_IDENTITY_FILE: identityFile,
        RESTORE_DATABASE_URL: 'postgres://restore.invalid/never_opened',
        RESTORE_CONFIRM_STAGING: stagingConfirmation,
        RESTORE_OWNER_ROLE: 'vow_restore_owner_ledger_tamper',
        RESTORE_DESTINATION: destination,
        BACKUP_MANIFEST_HMAC_SECRET: manifestSecret
      }
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /privacy Ledger archive checksum does not match/);
    await assert.rejects(readFile(path.join(destination, '.vow-restore-pending')));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test('restore rejects a substituted v3 manifest even when its public checksum is recomputed', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-manifest-tamper-'));
  const bundleDir = path.join(temporaryRoot, 'bundle');
  await writeFile(path.join(temporaryRoot, '.bundle-retention.lock'), '', { mode: 0o600 });
  const identityFile = path.join(temporaryRoot, 'age-identity.txt');
  try {
    await mkdir(bundleDir, { recursive: true, mode: 0o700 });
    await writeFile(identityFile, 'synthetic-age-identity', { mode: 0o600 });
    const original = [
      'format=vow-backup-bundle-v3',
      'snapshot_id=manifest_tamper',
      'snapshot_consistency=writer_quiesced',
      'postgres_archive=postgres/vow-postgres-manifest_tamper.dump.age',
      'postgres_sha256=' + 'a'.repeat(64),
      'private_media_archive=private-media/vow-private-media-manifest_tamper.tar.age',
      'private_media_sha256=' + 'b'.repeat(64),
      'privacy_ledger_archive=privacy-ledger/vow-privacy-ledger-20261129T120000Z-seq-1-11111111-1111-4111-8111-111111111111.ndjson.age',
      'privacy_ledger_sha256=' + 'c'.repeat(64),
      'privacy_ledger_watermark=1',
      'privacy_ledger_event_count=1',
      ''
    ].join('\n');
    const hmac = createHmac('sha256', manifestSecret).update(original).digest('hex') + '\n';
    await writeFile(path.join(bundleDir, 'manifest.txt'), original, { mode: 0o600 });
    await writeFile(path.join(bundleDir, 'manifest.hmac'), hmac, { mode: 0o600 });
    const tampered = original.replace('postgres_sha256=' + 'a'.repeat(64), 'postgres_sha256=' + 'd'.repeat(64));
    await writeFile(path.join(bundleDir, 'manifest.txt'), tampered, { mode: 0o600 });
    const manifestDigest = createHash('sha256').update(tampered).digest('hex');
    const hmacDigest = createHash('sha256').update(hmac).digest('hex');
    await writeFile(path.join(bundleDir, 'manifest.sha256'),
      manifestDigest + '  manifest.txt\n' + hmacDigest + '  manifest.hmac\n', { mode: 0o600 });

    const destination = path.join(temporaryRoot, 'restore-target');
    const result = spawnSync('bash', [restoreBundleScript], {
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        ...process.env,
        BACKUP_BUNDLE_DIR: bundleDir,
        AGE_IDENTITY_FILE: identityFile,
        RESTORE_DATABASE_URL: 'postgres://restore.invalid/never_opened',
        RESTORE_CONFIRM_STAGING: stagingConfirmation,
        RESTORE_OWNER_ROLE: 'vow_restore_owner_manifest_tamper',
        RESTORE_DESTINATION: destination,
        BACKUP_MANIFEST_HMAC_SECRET: manifestSecret
      }
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /backup bundle manifest authentication failed/);
    await assert.rejects(readFile(path.join(destination, '.vow-restore-pending')));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test('restore rejects a false atomic-snapshot declaration before touching staging targets', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-consistency-'));
  const bundleDir = path.join(temporaryRoot, 'bundle');
  await writeFile(path.join(temporaryRoot, '.bundle-retention.lock'), '', { mode: 0o600 });
  const identityFile = path.join(temporaryRoot, 'age-identity.txt');
  const postgresDir = path.join(bundleDir, 'postgres');
  const mediaDir = path.join(bundleDir, 'private-media');
  const postgresName = 'vow-postgres-consistency_fixture.dump.age';
  const mediaName = 'vow-private-media-consistency_fixture.tar.age';
  const destination = path.join(temporaryRoot, 'restore-target');
  try {
    await mkdir(postgresDir, { recursive: true, mode: 0o700 });
    await mkdir(mediaDir, { recursive: true, mode: 0o700 });
    await writeFile(identityFile, 'synthetic-age-identity', { mode: 0o600 });
    await writeFile(path.join(postgresDir, postgresName), 'synthetic-postgres-archive', { mode: 0o600 });
    await writeFile(path.join(mediaDir, mediaName), 'synthetic-media-archive', { mode: 0o600 });
    const manifest = [
      'format=vow-backup-bundle-v2',
      'snapshot_id=consistency_fixture',
      'snapshot_consistency=atomic',
      'postgres_archive=postgres/' + postgresName,
      'postgres_sha256=' + '0'.repeat(64),
      'private_media_archive=private-media/' + mediaName,
      'private_media_sha256=' + '0'.repeat(64),
      ''
    ].join('\n');
    await writeFile(path.join(bundleDir, 'manifest.txt'), manifest, { mode: 0o600 });
    const manifestDigest = createHash('sha256').update(manifest).digest('hex');
    await writeFile(path.join(bundleDir, 'manifest.sha256'), manifestDigest + '  manifest.txt\n', { mode: 0o600 });

    const result = spawnSync('bash', [restoreBundleScript], {
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        ...process.env,
        BACKUP_BUNDLE_DIR: bundleDir,
        AGE_IDENTITY_FILE: identityFile,
        RESTORE_DATABASE_URL: 'postgres://invalid/staging',
        RESTORE_CONFIRM_STAGING: stagingConfirmation,
        RESTORE_OWNER_ROLE: 'vow_restore_owner_consistency',
        RESTORE_DESTINATION: destination
      }
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /consistency declaration is invalid/);
    await assert.rejects(readFile(destination));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
