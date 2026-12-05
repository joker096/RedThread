import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { createHash, createHmac } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {
  collectOpsHealth,
  evaluateQueueHealth,
  inspectBackupDirectory,
  inspectBackupBundleDirectory,
  opsHealthExitCode,
  sendHealthchecksSignal
} from './ops-health-report.js';

const manifestSecret = 'ops-bundle-manifest-test-secret-at-least-32-bytes';

async function addBundle(root, snapshotId = '20261130T120000Z') {
  const bundleDir = path.join(root, snapshotId);
  const ledgerName = 'vow-privacy-ledger-20261130T120000Z-seq-1-11111111-1111-4111-8111-111111111111.ndjson.age';
  const entries = [
    ['postgres', 'postgres', `vow-postgres-${snapshotId}.dump.age`, 'postgres ciphertext'],
    ['private_photo', 'private-photo', `vow-private-media-${snapshotId}.tar.age`, 'photo ciphertext'],
    ['private_voice_intro', 'private-voice-intro', `vow-private-media-${snapshotId}.tar.age`, 'voice ciphertext'],
    ['identity_l3', 'identity-l3', `vow-private-media-${snapshotId}.tar.age`, 'L3 ciphertext'],
    ['privacy_ledger', 'privacy-ledger', ledgerName, 'Ledger ciphertext']
  ];
  const digests = {};
  for (const [key, directory, name, bytes] of entries) {
    const target = path.join(bundleDir, directory);
    await mkdir(target, { recursive: true });
    const archive = path.join(target, name);
    await writeFile(archive, bytes);
    const digest = createHash('sha256').update(bytes).digest('hex');
    digests[key] = digest;
    await writeFile(archive + '.sha256', digest + '  ' + name + '\n');
  }
  const manifest = [
    'format=vow-backup-bundle-v4',
    'snapshot_id=' + snapshotId,
    'snapshot_consistency=writer_quiesced',
    'postgres_archive=postgres/' + entries[0][2],
    'postgres_sha256=' + digests.postgres,
    'private_photo_archive=private-photo/' + entries[1][2],
    'private_photo_sha256=' + digests.private_photo,
    'private_voice_intro_archive=private-voice-intro/' + entries[2][2],
    'private_voice_intro_sha256=' + digests.private_voice_intro,
    'identity_l3_archive=identity-l3/' + entries[3][2],
    'identity_l3_sha256=' + digests.identity_l3,
    'privacy_ledger_archive=privacy-ledger/' + ledgerName,
    'privacy_ledger_sha256=' + digests.privacy_ledger,
    'privacy_ledger_watermark=1',
    'privacy_ledger_event_count=1',
    ''
  ].join('\n');
  const hmac = createHmac('sha256', manifestSecret).update(manifest).digest('hex') + '\n';
  await writeFile(path.join(bundleDir, 'manifest.txt'), manifest);
  await writeFile(path.join(bundleDir, 'manifest.hmac'), hmac);
  await writeFile(path.join(bundleDir, 'manifest.sha256'),
    createHash('sha256').update(manifest).digest('hex') + '  manifest.txt\n' +
    createHash('sha256').update(hmac).digest('hex') + '  manifest.hmac\n');
  return bundleDir;
}

test('queue health is healthy when there is no outstanding purge work', () => {
  const report = evaluateQueueHealth({
    queue_name: 'private_photo',
    pending: 0,
    due: 0,
    retrying: 0,
    failed: 0,
    oldest_created_at: null,
    max_attempts: 0
  });
  assert.equal(report.status, 'healthy');
  assert.deepEqual(report.reasons, []);
});

test('failed L3 purge jobs make the operations report critical', () => {
  const report = evaluateQueueHealth({
    queue_name: 'identity_l3_media',
    pending: 1,
    due: 0,
    retrying: 1,
    failed: 1,
    oldest_created_at: new Date(),
    max_attempts: 5
  });
  assert.equal(report.status, 'critical');
  assert.ok(report.reasons.includes('failed_jobs_present'));
});

test('oldest pending purge work crosses the configured critical threshold', () => {
  const now = new Date('2026-11-13T12:00:00.000Z');
  const report = evaluateQueueHealth({
    queue_name: 'private_voice_intro',
    pending: 1,
    due: 1,
    retrying: 0,
    failed: 0,
    oldest_created_at: new Date(now.getTime() - 25 * 60 * 60_000),
    max_attempts: 0
  }, { now });
  assert.equal(report.status, 'critical');
  assert.ok(report.reasons.includes('oldest_job_exceeds_critical_age'));
});

test('acknowledged privacy operations are visible and age from ACK time, not original intent time', () => {
  const now = new Date('2026-12-03T12:00:00.000Z');
  const report = evaluateQueueHealth({
    queue_name: 'privacy_recovery_ack_gated_operations',
    pending: 1,
    due: 0,
    retrying: 1,
    failed: 0,
    oldest_created_at: new Date(now.getTime() - 10 * 60_000),
    acknowledged_awaiting_apply: 1,
    max_attempts: 0
  }, { now });
  assert.equal(report.status, 'warning');
  assert.equal(report.acknowledgedAwaitingApply, 1);
  assert.equal(report.oldestMinutes, 10);
  assert.ok(report.reasons.includes('acknowledged_operations_awaiting_domain_apply'));
});

test('operations report fails closed when required off-host backup locations are unconfigured', async () => {
  const pool = {
    async query() {
      return {
        rows: [
          { queue_name: 'private_photo', pending: 0, due: 0, retrying: 0, failed: 0, oldest_created_at: null, max_attempts: 0 },
          { queue_name: 'private_voice_intro', pending: 0, due: 0, retrying: 0, failed: 0, oldest_created_at: null, max_attempts: 0 },
          { queue_name: 'identity_l3_media', pending: 0, due: 0, retrying: 0, failed: 0, oldest_created_at: null, max_attempts: 0 },
          { queue_name: 'privacy_recovery_ledger_outbox', pending: 0, due: 0, retrying: 0, failed: 0, oldest_created_at: null, max_attempts: 0 }
        ]
      };
    }
  };
  const report = await collectOpsHealth({ pool, now: new Date('2026-11-13T12:00:00Z') });
  assert.equal(report.status, 'critical');
  assert.deepEqual(report.configurationIssues, ['backup_bundle_not_configured']);
  assert.equal(report.backups.bundle.status, 'not_configured');
  assert.equal(report.backups.postgres.status, 'not_configured');
  assert.equal(report.backups.privatePhoto.status, 'not_configured');
  assert.equal(report.backups.privateVoice.status, 'not_configured');
  assert.equal(report.backups.identityL3.status, 'not_configured');
  assert.equal(opsHealthExitCode(report), 2);
});

test('bundle health verifies HMAC and all five artifact digests before reporting freshness', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-ops-bundle-'));
  try {
    await addBundle(root);
    const report = await inspectBackupBundleDirectory(root, {
      manifestHmacSecret: manifestSecret,
      now: new Date('2026-11-30T12:00:00.000Z')
    });
    assert.equal(report.status, 'healthy');
    assert.equal(report.manifest, 'authenticated');
    assert.equal(report.artifactsChecked, 5);
    assert.equal(report.latest, '20261130T120000Z');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('bundle health is critical when manifest HMAC is unavailable or invalid', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-ops-bundle-hmac-'));
  try {
    const bundleDir = await addBundle(root);
    const missingSecret = await inspectBackupBundleDirectory(root, {
      manifestHmacSecret: '',
      now: new Date('2026-11-30T12:00:00.000Z')
    });
    assert.equal(missingSecret.status, 'critical');
    assert.equal(missingSecret.reason, 'backup_manifest_hmac_secret_not_configured');

    await writeFile(path.join(bundleDir, 'manifest.hmac'), '0'.repeat(64) + '\n');
    const digest = createHash('sha256').update(await readFile(path.join(bundleDir, 'manifest.hmac'))).digest('hex');
    const manifestDigest = createHash('sha256').update(await readFile(path.join(bundleDir, 'manifest.txt'))).digest('hex');
    await writeFile(path.join(bundleDir, 'manifest.sha256'),
      manifestDigest + '  manifest.txt\n' + digest + '  manifest.hmac\n');
    const invalid = await inspectBackupBundleDirectory(root, {
      manifestHmacSecret: manifestSecret,
      now: new Date('2026-11-30T12:00:00.000Z')
    });
    assert.equal(invalid.status, 'critical');
    assert.match(invalid.reason, /backup_bundle_manifest_authentication_failed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('bundle freshness crosses the warning threshold using the completed snapshot directory time', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-ops-bundle-stale-'));
  try {
    const bundleDir = await addBundle(root);
    const now = new Date('2026-11-30T12:00:00.000Z');
    const oldTime = new Date(now.getTime() - 30 * 60 * 60_000);
    await utimes(bundleDir, oldTime, oldTime);
    const report = await inspectBackupBundleDirectory(root, { manifestHmacSecret: manifestSecret, now });
    assert.equal(report.status, 'warning');
    assert.equal(report.reason, 'latest_backup_exceeds_warning_age');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('required bundle root satisfies the backup health gate without legacy directory duplication', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-ops-bundle-required-'));
  try {
    await addBundle(root);
    const pool = { async query() { return { rows: [] }; } };
    const report = await collectOpsHealth({
      pool,
      backupBundleDir: root,
      backupManifestHmacSecret: manifestSecret,
      postgresBackupDir: null,
      privatePhotoBackupDir: null,
      privateVoiceBackupDir: null,
      identityL3BackupDir: null,
      now: new Date('2026-11-30T12:00:00.000Z')
    });
    assert.equal(report.backups.bundle.status, 'healthy');
    assert.equal(report.status, 'healthy');
    assert.deepEqual(report.configurationIssues, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('backup health requires a matching checksum sidecar and checks archive age', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-ops-backup-'));
  try {
    const archiveName = 'vow-postgres-20261113T115500Z.dump.age';
    const archivePath = path.join(root, archiveName);
    const checksum = createHash('sha256').update('encrypted-fixture').digest('hex');
    const now = new Date('2026-11-13T12:00:00.000Z');
    await writeFile(archivePath, 'encrypted-fixture');
    await writeFile(archivePath + '.sha256', checksum + '  ' + archiveName + '\n');
    const healthy = await inspectBackupDirectory(root, {
      archivePattern: /^vow-postgres-.*\.dump\.age$/,
      now
    });
    assert.equal(healthy.status, 'healthy');
    assert.equal(healthy.checksum, 'verified');

    await rm(archivePath + '.sha256');
    const missingChecksum = await inspectBackupDirectory(root, {
      archivePattern: /^vow-postgres-.*\.dump\.age$/,
      now
    });
    assert.equal(missingChecksum.status, 'critical');
    assert.equal(missingChecksum.reason, 'latest_backup_checksum_missing');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('backup health rejects a well-formed but incorrect checksum digest', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-ops-backup-bad-checksum-'));
  try {
    const archiveName = 'vow-postgres-20261113T115500Z.dump.age';
    const archivePath = path.join(root, archiveName);
    await writeFile(archivePath, 'encrypted-fixture');
    await writeFile(archivePath + '.sha256', 'a'.repeat(64) + '  ' + archiveName + '\n');
    const report = await inspectBackupDirectory(root, {
      archivePattern: /^vow-postgres-.*\.dump\.age$/,
      now: new Date('2026-11-13T12:00:00.000Z')
    });
    assert.equal(report.status, 'critical');
    assert.equal(report.reason, 'latest_backup_checksum_mismatch');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('configured backup directory with no encrypted artifacts is critical', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-ops-empty-backup-'));
  try {
    const report = await inspectBackupDirectory(root, {
      archivePattern: /^vow-private-media-.*\.tar\.age$/,
      now: new Date()
    });
    assert.equal(report.status, 'critical');
    assert.equal(report.reason, 'no_encrypted_backup_found');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('stale encrypted backup crosses the warning age threshold', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-ops-stale-backup-'));
  try {
    const archiveName = 'vow-private-media-20261110T000000Z.tar.age';
    const archivePath = path.join(root, archiveName);
    const now = new Date('2026-11-13T12:00:00.000Z');
    await writeFile(archivePath, 'encrypted-fixture');
    const checksum = createHash('sha256').update(await readFile(archivePath)).digest('hex');
    await writeFile(archivePath + '.sha256', checksum + '  ' + archiveName + '\n');
    const oldTime = new Date(now.getTime() - 30 * 60 * 60_000);
    await utimes(archivePath, oldTime, oldTime);
    const report = await inspectBackupDirectory(root, {
      archivePattern: /^vow-private-media-.*\.tar\.age$/,
      now
    });
    assert.equal(report.status, 'warning');
    assert.equal(report.reason, 'latest_backup_exceeds_warning_age');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('operations report reads all durable purge queues from PostgreSQL', {
  skip: !process.env.DATABASE_URL ? 'DATABASE_URL is not configured' : false,
  timeout: 15_000
}, async () => {
  const report = await collectOpsHealth({
    databaseUrl: process.env.DATABASE_URL,
    postgresBackupDir: null,
    privatePhotoBackupDir: null,
    privateVoiceBackupDir: null,
    identityL3BackupDir: null
  });
  assert.equal(report.queues.length, 7);
  assert.deepEqual(report.queues.map(queue => queue.queue).sort(), [
    'gift_address_draft_ttl',
    'identity_l3_media',
    'privacy_recovery_ack_gated_operations',
    'privacy_recovery_ledger_intents',
    'privacy_recovery_ledger_outbox',
    'private_photo',
    'private_voice_intro'
  ]);
});

test('required backup locations become critical when deployment monitoring enables the gate', async () => {
  const pool = {
    async query() {
      return {
        rows: [
          { queue_name: 'private_photo', pending: 0, due: 0, retrying: 0, failed: 0, oldest_created_at: null, max_attempts: 0 },
          { queue_name: 'private_voice_intro', pending: 0, due: 0, retrying: 0, failed: 0, oldest_created_at: null, max_attempts: 0 },
          { queue_name: 'identity_l3_media', pending: 0, due: 0, retrying: 0, failed: 0, oldest_created_at: null, max_attempts: 0 },
          { queue_name: 'privacy_recovery_ledger_outbox', pending: 0, due: 0, retrying: 0, failed: 0, oldest_created_at: null, max_attempts: 0 }
        ]
      };
    }
  };
  const report = await collectOpsHealth({ pool, requireBackups: true });
  assert.equal(report.status, 'critical');
  assert.deepEqual(report.configurationIssues, ['backup_bundle_not_configured']);
  assert.equal(opsHealthExitCode(report), 2);
});

test('Healthchecks.io receives a success ping for a healthy report and a failure ping otherwise', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true };
  };
  const healthy = await sendHealthchecksSignal({
    status: 'healthy',
    generatedAt: '2026-11-13T12:00:00.000Z',
    queues: [{
      queue: 'privacy_recovery_ack_gated_operations', status: 'warning', pending: 1,
      due: 0, retrying: 1, failed: 0, acknowledgedAwaitingApply: 1, oldestMinutes: 10
    }],
    backups: {}
  }, { pingUrl: 'https://hc-ping.com/12345678-1234-1234-1234-123456789abc', fetchImpl });
  const warning = await sendHealthchecksSignal({
    status: 'warning',
    generatedAt: '2026-11-13T12:15:00.000Z',
    queues: [],
    backups: {}
  }, { pingUrl: 'https://hc-ping.com/12345678-1234-1234-1234-123456789abc', fetchImpl });
  assert.deepEqual(healthy, { status: 'sent', signal: 'success' });
  assert.deepEqual(warning, { status: 'sent', signal: 'fail' });
  assert.equal(calls[0].url, 'https://hc-ping.com/12345678-1234-1234-1234-123456789abc');
  assert.equal(calls[1].url, 'https://hc-ping.com/12345678-1234-1234-1234-123456789abc/fail');
  assert.equal(calls[0].options.method, 'POST');
  const payload = JSON.parse(calls[0].options.body);
  assert.equal(payload.queues[0].acknowledgedAwaitingApply, 1,
    'Healthchecks.io must receive the privacy domain-apply backlog signal');
});

test('Healthchecks.io integration rejects non-HTTPS and non-Healthchecks destinations', async () => {
  await assert.rejects(
    sendHealthchecksSignal({ status: 'healthy' }, {
      pingUrl: 'http://hc-ping.com/12345678-1234-1234-1234-123456789abc',
      fetchImpl: async () => ({ ok: true })
    }),
    /base HTTPS Healthchecks.io ping URL/
  );
  await assert.rejects(
    sendHealthchecksSignal({ status: 'healthy' }, {
      pingUrl: 'https://example.com/secret',
      fetchImpl: async () => ({ ok: true })
    }),
    /base HTTPS Healthchecks.io ping URL/
  );
});


test('operations health independently requires and verifies the Identity L3 backup location', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-ops-l3-backup-'));
  try {
    const archiveName = 'vow-private-media-l3-20261113T115500Z.tar.age';
    const archivePath = path.join(root, archiveName);
    const bytes = 'encrypted-l3-fixture';
    await writeFile(archivePath, bytes);
    const checksum = createHash('sha256').update(bytes).digest('hex');
    await writeFile(archivePath + '.sha256', checksum + '  ' + archiveName + '\n');
    const pool = { async query() { return { rows: [] }; } };
    const report = await collectOpsHealth({
      pool,
      now: new Date('2026-11-13T12:00:00.000Z'),
      postgresBackupDir: null,
      privatePhotoBackupDir: null,
      privateVoiceBackupDir: null,
      identityL3BackupDir: root
    });
    assert.equal(report.backups.identityL3.status, 'healthy');
    assert.equal(report.configurationIssues[0], 'backup_bundle_not_configured');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
