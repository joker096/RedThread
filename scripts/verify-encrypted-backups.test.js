import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink } from 'node:fs/promises';
import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {
  verifyEncryptedBackupDirectory,
  verifyEncryptedBackupBundleDirectory,
  verifyConfiguredEncryptedBackups
} from './verify-encrypted-backups.js';

const manifestSecret = 'bundle-manifest-test-secret-with-at-least-32-bytes';

async function addBackup(root, name, bytes) {
  const archive = path.join(root, name);
  await writeFile(archive, bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  await writeFile(archive + '.sha256', digest + '  ' + name + '\n');
  return archive;
}

async function addBundle(root, snapshotId = '20261130T120000Z', snapshotSequence = '1', format = 'vow-backup-bundle-v5') {
  const bundleDir = path.join(root, snapshotId);
  const ledgerName = 'vow-privacy-ledger-20261130T120000Z-seq-1-11111111-1111-4111-8111-111111111111.ndjson.age';
  const artifacts = [
    { key: 'postgres', directory: 'postgres', name: `vow-postgres-${snapshotId}.dump.age`, bytes: 'postgres ciphertext' },
    { key: 'private_photo', directory: 'private-photo', name: `vow-private-media-${snapshotId}.tar.age`, bytes: 'photo ciphertext' },
    { key: 'private_voice_intro', directory: 'private-voice-intro', name: `vow-private-media-${snapshotId}.tar.age`, bytes: 'voice ciphertext' },
    { key: 'identity_l3', directory: 'identity-l3', name: `vow-private-media-${snapshotId}.tar.age`, bytes: 'L3 ciphertext' },
    { key: 'privacy_ledger', directory: 'privacy-ledger', name: ledgerName, bytes: 'Ledger ciphertext' }
  ];
  const digests = {};
  for (const artifact of artifacts) {
    const directory = path.join(bundleDir, artifact.directory);
    await mkdir(directory, { recursive: true });
    const archivePath = path.join(directory, artifact.name);
    await writeFile(archivePath, artifact.bytes);
    const digest = createHash('sha256').update(artifact.bytes).digest('hex');
    digests[artifact.key] = digest;
    await writeFile(archivePath + '.sha256', digest + '  ' + artifact.name + '\n');
  }
  const manifest = [
    'format=' + format,
    'snapshot_id=' + snapshotId,
    'snapshot_consistency=writer_quiesced',
    'postgres_archive=postgres/' + artifacts[0].name,
    'postgres_sha256=' + digests.postgres,
    'private_photo_archive=private-photo/' + artifacts[1].name,
    'private_photo_sha256=' + digests.private_photo,
    'private_voice_intro_archive=private-voice-intro/' + artifacts[2].name,
    'private_voice_intro_sha256=' + digests.private_voice_intro,
    'identity_l3_archive=identity-l3/' + artifacts[3].name,
    'identity_l3_sha256=' + digests.identity_l3,
    'privacy_ledger_archive=privacy-ledger/' + ledgerName,
    'privacy_ledger_sha256=' + digests.privacy_ledger,
    'privacy_ledger_watermark=1',
    'privacy_ledger_event_count=1',
    ...(format === 'vow-backup-bundle-v5' ? ['privacy_ledger_snapshot_sequence=' + snapshotSequence] : []),
    ''
  ].join('\n');
  const hmac = createHmac('sha256', manifestSecret).update(manifest).digest('hex') + '\n';
  await writeFile(path.join(bundleDir, 'manifest.txt'), manifest);
  await writeFile(path.join(bundleDir, 'manifest.hmac'), hmac);
  const manifestDigest = createHash('sha256').update(manifest).digest('hex');
  const hmacDigest = createHash('sha256').update(hmac).digest('hex');
  await writeFile(path.join(bundleDir, 'manifest.sha256'),
    manifestDigest + '  manifest.txt\n' + hmacDigest + '  manifest.hmac\n');
  return { bundleDir, artifacts, manifest };
}

test('verifies actual encrypted backup bytes against a matching sidecar', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-verify-'));
  try {
    await addBackup(root, 'vow-postgres-20261113T120000Z.dump.age', 'encrypted-fixture');
    const result = await verifyEncryptedBackupDirectory(root, {
      name: 'postgres',
      pattern: /^vow-postgres-.*\.dump\.age$/
    });
    assert.deepEqual(result, { name: 'postgres', status: 'verified', checked: 1, failures: [] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('detects a backup changed after its checksum was written', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-corrupt-'));
  try {
    const archive = await addBackup(root, 'vow-private-media-20261113T120000Z.tar.age', 'original');
    await writeFile(archive, 'tampered');
    const result = await verifyEncryptedBackupDirectory(root, {
      name: 'privatePhoto',
      pattern: /^vow-private-media-.*\.tar\.age$/
    });
    assert.equal(result.status, 'failed');
    assert.ok(result.failures.includes('backup_checksum_mismatch'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects malformed sidecars and sidecars naming a different archive', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-sidecar-'));
  try {
    const archive = await addBackup(root, 'vow-postgres-20261113T120000Z.dump.age', 'fixture');
    await writeFile(archive + '.sha256', 'a'.repeat(64) + '  other.dump.age\n');
    const result = await verifyEncryptedBackupDirectory(root, {
      name: 'postgres',
      pattern: /^vow-postgres-.*\.dump\.age$/
    });
    assert.equal(result.status, 'failed');
    assert.ok(result.failures.includes('backup_checksum_malformed_or_filename_mismatch'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects symlinked backup artifacts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-symlink-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-outside-'));
  try {
    const target = await addBackup(outside, 'vow-postgres-20261113T120000Z.dump.age', 'fixture');
    await symlink(target, path.join(root, path.basename(target)));
    await writeFile(path.join(root, path.basename(target) + '.sha256'), 'a'.repeat(64) + '  ' + path.basename(target) + '\n');
    const result = await verifyEncryptedBackupDirectory(root, {
      name: 'postgres',
      pattern: /^vow-postgres-.*\.dump\.age$/
    });
    assert.equal(result.status, 'failed');
    assert.ok(result.failures.includes('backup_archive_not_a_regular_file'));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('reports missing configuration separately from verified backups', async () => {
  const report = await verifyConfiguredEncryptedBackups({});
  assert.equal(report.status, 'not_configured');
  assert.ok(report.results.every(result => result.status === 'not_configured'));
  assert.deepEqual(report.results.map(result => result.name), ['bundle', 'postgres', 'privatePhoto', 'privateVoice', 'identityL3']);
});

test('partial backup configuration is not reported as fully verified', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-partial-'));
  try {
    const archive = 'vow-postgres-20261113T120000Z.dump.age';
    await addBackup(root, archive, 'encrypted-fixture');
    const report = await verifyConfiguredEncryptedBackups({
      OPS_POSTGRES_BACKUP_DIR: root
    });
    assert.equal(report.status, 'partially_configured');
    assert.deepEqual(report.results.map(result => result.status), [
      'not_configured', 'verified', 'not_configured', 'not_configured', 'not_configured'
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('verifies every authenticated v5 bundle artifact and validates all five encrypted payload types', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-bundle-verify-'));
  const identity = path.join(root, 'age-identity.txt');
  try {
    const { artifacts } = await addBundle(root);
    await writeFile(identity, 'AGE-SECRET-KEY-TEST');
    const calls = [];
    const result = await verifyEncryptedBackupBundleDirectory(root, {
      manifestHmacSecret: manifestSecret,
      ageIdentityFile: identity,
      archiveValidator: async (...args) => { calls.push(args); }
    });
    assert.equal(result.status, 'verified');
    assert.equal(result.checked, 5);
    assert.equal(result.bundlesChecked, 1);
    assert.equal(result.cryptographicallyChecked, 5);
    assert.deepEqual(calls.map(call => call[2]), ['postgres', 'tar', 'tar', 'tar', 'ledger']);
    assert.equal(result.latest, '20261130T120000Z');
    assert.equal(artifacts.length, 5);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('bundle verifier rejects a recomputed public checksum when manifest HMAC is stale', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-bundle-hmac-'));
  try {
    const { bundleDir, manifest } = await addBundle(root);
    const tampered = manifest.replace(/postgres_sha256=[a-f0-9]{64}/, 'postgres_sha256=' + 'f'.repeat(64));
    await writeFile(path.join(bundleDir, 'manifest.txt'), tampered);
    const manifestDigest = createHash('sha256').update(tampered).digest('hex');
    const hmac = await readFile(path.join(bundleDir, 'manifest.hmac'));
    const hmacDigest = createHash('sha256').update(hmac).digest('hex');
    await writeFile(path.join(bundleDir, 'manifest.sha256'),
      manifestDigest + '  manifest.txt\n' + hmacDigest + '  manifest.hmac\n');
    const result = await verifyEncryptedBackupBundleDirectory(root, { manifestHmacSecret: manifestSecret });
    assert.equal(result.status, 'failed');
    assert.ok(result.failures.some(reason => reason.includes('backup_bundle_manifest_authentication_failed')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('configured v4 bundle is the complete backup set even without legacy per-volume directories', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-bundle-configured-'));
  try {
    await addBundle(root);
    const report = await verifyConfiguredEncryptedBackups({
      OPS_BACKUP_BUNDLE_DIR: root,
      BACKUP_MANIFEST_HMAC_SECRET: manifestSecret
    });
    assert.equal(report.status, 'verified');
    assert.equal(report.results[0].name, 'bundle');
    assert.equal(report.results[0].checked, 5);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('configured empty backup directory fails closed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-empty-'));
  try {
    const result = await verifyEncryptedBackupDirectory(root, {
      name: 'postgres',
      pattern: /^vow-postgres-.*\.dump\.age$/
    });
    assert.equal(result.status, 'failed');
    assert.ok(result.failures.includes('no_encrypted_backup_found'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('runs authenticated decryption and archive-format validation when an age identity is configured', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-crypto-'));
  const identity = path.join(root, 'age-identity.txt');
  try {
    await addBackup(root, 'vow-private-media-20261113T120000Z.tar.age', 'ciphertext-fixture');
    await writeFile(identity, 'AGE-SECRET-KEY-TEST');
    const calls = [];
    const result = await verifyEncryptedBackupDirectory(root, {
      name: 'privatePhoto',
      pattern: /^vow-private-media-.*\.tar\.age$/,
      ageIdentityFile: identity,
      archiveValidator: async (...args) => { calls.push(args); }
    });
    assert.equal(result.status, 'verified');
    assert.equal(result.checked, 1);
    assert.equal(result.cryptographicallyChecked, 1);
    assert.deepEqual(calls, [[
      path.join(root, 'vow-private-media-20261113T120000Z.tar.age'),
      identity,
      'tar'
    ]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('fails a backup set when authenticated archive validation rejects its contents', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-crypto-fail-'));
  const identity = path.join(root, 'age-identity.txt');
  try {
    await addBackup(root, 'vow-postgres-20261113T120000Z.dump.age', 'ciphertext-fixture');
    await writeFile(identity, 'AGE-SECRET-KEY-TEST');
    const result = await verifyEncryptedBackupDirectory(root, {
      name: 'postgres',
      pattern: /^vow-postgres-.*\.dump\.age$/,
      ageIdentityFile: identity,
      archiveValidator: async () => { throw new Error('backup_archive_authentication_or_format_invalid'); }
    });
    assert.equal(result.status, 'failed');
    assert.ok(result.failures.includes('backup_archive_authentication_or_format_invalid'));
    assert.equal(result.cryptographicallyChecked, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects a symlinked age identity before inspecting backup archives', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-identity-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-identity-outside-'));
  try {
    await addBackup(root, 'vow-postgres-20261113T120000Z.dump.age', 'ciphertext-fixture');
    const target = path.join(outside, 'identity.txt');
    await writeFile(target, 'AGE-SECRET-KEY-TEST');
    const identity = path.join(root, 'identity.txt');
    await symlink(target, identity);
    const result = await verifyEncryptedBackupDirectory(root, {
      name: 'postgres',
      pattern: /^vow-postgres-.*\.dump\.age$/,
      ageIdentityFile: identity
    });
    assert.equal(result.status, 'failed');
    assert.ok(result.failures.includes('backup_identity_not_a_regular_file'));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});


test('verifies Identity L3 archives from their dedicated backup directory', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-backup-l3-'));
  try {
    await addBackup(root, 'vow-private-media-l3-20261113T120000Z.tar.age', 'encrypted-l3-fixture');
    const report = await verifyConfiguredEncryptedBackups({ OPS_PRIVATE_IDENTITY_L3_BACKUP_DIR: root });
    assert.equal(report.status, 'partially_configured');
    const l3 = report.results.find(result => result.name === 'identityL3');
    assert.deepEqual(l3, { name: 'identityL3', status: 'verified', checked: 1, failures: [] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('rejects a v5 manifest whose snapshot sequence exceeds its authenticated Ledger export watermark',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'vow-backup-bundle-boundary-'));
 try{
  await addBundle(root,'20261201T120000Z','2');
  const result=await verifyEncryptedBackupBundleDirectory(root,{manifestHmacSecret:manifestSecret});
  assert.equal(result.status,'failed');
  assert.ok(result.failures.some(reason=>reason.includes('backup_bundle_snapshot_ledger_sequence_invalid')));
 }finally{await rm(root,{recursive:true,force:true});}
});


test('continues to verify authenticated v4 bundles as legacy archives',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'vow-backup-bundle-v4-'));
 try{
  await addBundle(root,'20261129T120000Z','1','vow-backup-bundle-v4');
  const result=await verifyEncryptedBackupBundleDirectory(root,{manifestHmacSecret:manifestSecret});
  assert.equal(result.status,'verified');
  assert.equal(result.checked,5);
 }finally{await rm(root,{recursive:true,force:true});}
});
