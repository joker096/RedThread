import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const script = new URL('./restore-private-media.sh', import.meta.url).pathname;

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-private-media-restore-'));
  const bin = path.join(root, 'bin');
  const source = path.join(root, 'source');
  const backup = path.join(root, 'media.tar.age');
  const identity = path.join(root, 'identity.txt');
  const destination = path.join(root, 'restored');
  await mkdir(bin);
  await mkdir(source);
  await writeFile(path.join(source, 'photo-fixture.txt'), 'private-photo-fixture');
  await writeFile(identity, 'AGE-SECRET-IDENTITY-FIXTURE');
  const age = path.join(bin, 'age');
  await writeFile(age, `#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "\${2:-}" != "--identity" || ! -r "\${3:-}" ]]; then
  echo "age identity descriptor was not inherited" >&2
  exit 25
fi
cat -- "\${3}" >/dev/null
archive="\${!#}"
if [[ "\${FAIL_AGE:-0}" == "1" ]]; then exit 23; fi
if [[ "\${PARTIAL_AGE:-0}" == "1" ]]; then
  head -c 1 -- "$archive"
  exit 23
fi
if [[ "\${REPLACE_ORIGINAL_ON_FIRST_AGE:-0}" == "1" && ! -e "\${REPLACE_MARKER:-}" ]]; then
  cp -- "$REPLACEMENT_ARCHIVE_FILE" "$ORIGINAL_ARCHIVE_FILE"
  touch "$REPLACE_MARKER"
fi
cat -- "$archive"
`);
  await chmod(age, 0o700);
  const packed = spawnSync('tar', ['--create', '--file', backup, '--directory', source, '.']);
  assert.equal(packed.status, 0);
  await chmod(backup, 0o600);
  await chmod(identity, 0o600);
  await writeFile(`${backup}.sha256`, `${(await import('node:crypto')).createHash('sha256').update(await readFile(backup)).digest('hex')}  ${path.basename(backup)}\n`, { mode: 0o600 });
  await chmod(`${backup}.sha256`, 0o600);
  return { root, bin, backup, identity, destination };
}

function run(f, overrides = {}) {
  return spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH || ''}`,
      ARCHIVE_FILE: f.backup,
      AGE_IDENTITY_FILE: f.identity,
      RESTORE_DESTINATION: f.destination,
      ...overrides
    }
  });
}

test('private media restore rejects an archive that differs from the authenticated bundle digest', async () => {
  const f = await fixture();
  try {
    const { createHash } = await import('node:crypto');
    const expected = createHash('sha256').update('different authenticated archive').digest('hex');
    const result = run(f, { RESTORE_EXPECTED_ARCHIVE_SHA256: expected });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match the authenticated bundle manifest/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
 
test('private media restore verifies checksum and extracts into a new private staging directory', async () => {
  const f = await fixture();
  try {
    const result = run(f);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const restoreScript = await readFile(script, 'utf8');
    assert.equal((restoreScript.match(/age --decrypt --identity \/proc\/self\/fd\/7/g) || []).length, 2,
      'both validation and extraction decryptions must use the unlinked inherited identity descriptor');
    assert.doesNotMatch(restoreScript, /age --decrypt --identity "\$identity_snapshot"/);
    assert.equal(await readFile(path.join(f.destination, 'photo-fixture.txt'), 'utf8'), 'private-photo-fixture');
    assert.equal((await lstat(f.destination)).mode & 0o777, 0o700);
    assert.equal(await readFile(path.join(f.destination, '.vow-restore-pending'), 'utf8'), '',
      'restored media must be explicitly marked pending until privacy reconciliation succeeds');
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore uses one immutable encrypted snapshot if the source archive is replaced between validation and extraction', async () => {
  const f = await fixture();
  const replacementDir = path.join(f.root, 'replacement');
  const replacementArchive = path.join(f.root, 'replacement.tar.age');
  const marker = path.join(f.root, 'source-replaced');
  try {
    await mkdir(replacementDir);
    await writeFile(path.join(replacementDir, 'attacker-fixture.txt'), 'must-not-be-restored');
    const packed = spawnSync('tar', ['--create', '--file', replacementArchive, '--directory', replacementDir, '.']);
    assert.equal(packed.status, 0, packed.stderr?.toString());
    const result = run(f, {
      REPLACE_ORIGINAL_ON_FIRST_AGE: '1',
      ORIGINAL_ARCHIVE_FILE: f.backup,
      REPLACEMENT_ARCHIVE_FILE: replacementArchive,
      REPLACE_MARKER: marker
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(await readFile(path.join(f.destination, 'photo-fixture.txt'), 'utf8'), 'private-photo-fixture');
    await assert.rejects(lstat(path.join(f.destination, 'attacker-fixture.txt')), { code: 'ENOENT' });
    assert.equal(await readFile(marker, 'utf8'), '');
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore refuses group/world-readable backup or identity files', async () => {
  const f = await fixture();
  try {
    await chmod(f.backup, 0o644);
    const archiveResult = run(f);
    assert.notEqual(archiveResult.status, 0);
    assert.match(archiveResult.stderr, /private regular files/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
    await chmod(f.backup, 0o600);
    await chmod(f.identity, 0o644);
    const identityResult = run(f);
    assert.notEqual(identityResult.status, 0);
    assert.match(identityResult.stderr, /private regular files/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore refuses an existing destination without changing it', async () => {
  const f = await fixture();
  try {
    await mkdir(f.destination);
    await writeFile(path.join(f.destination, 'keep.txt'), 'keep');
    const result = run(f);
    assert.notEqual(result.status, 0);
    assert.equal(await readFile(path.join(f.destination, 'keep.txt'), 'utf8'), 'keep');
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore refuses a symlink destination', async () => {
  const f = await fixture();
  try {
    const target = path.join(f.root, 'target');
    await mkdir(target);
    await symlink(target, f.destination);
    const result = run(f);
    assert.notEqual(result.status, 0);
    assert.equal((await lstat(f.destination)).isSymbolicLink(), true);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore rejects a checksum mismatch before creating destination', async () => {
  const f = await fixture();
  try {
    await writeFile(f.backup, 'tampered archive');
    const result = run(f);
    assert.notEqual(result.status, 0);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore removes staging output when decryption fails before producing data', async () => {
  const f = await fixture();
  try {
    const result = run(f, { FAIL_AGE: '1' });
    assert.notEqual(result.status, 0);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore removes partial staging output when the decrypt stream is interrupted', async () => {
  const f = await fixture();
  try {
    const result = run(f, { PARTIAL_AGE: '1' });
    assert.notEqual(result.status, 0);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});


async function replaceArchive(f, source) {
  const packed = spawnSync('tar', ['--create', '--file', f.backup, '--directory', source, '.']);
  assert.equal(packed.status, 0, packed.stderr?.toString());
  const { createHash } = await import('node:crypto');
  const digest = createHash('sha256').update(await readFile(f.backup)).digest('hex');
  await writeFile(`${f.backup}.sha256`, `${digest}  ${path.basename(f.backup)}\\n`);
}

test('private media restore rejects symlink members before extracting anything', async () => {
  const f = await fixture();
  const malicious = path.join(f.root, 'malicious');
  try {
    await mkdir(malicious);
    await writeFile(path.join(f.root, 'outside-secret.txt'), 'must-not-be-exposed');
    await symlink(path.join(f.root, 'outside-secret.txt'), path.join(malicious, 'external-link'));
    await replaceArchive(f, malicious);
    const result = run(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /link or special filesystem entry/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(f.root, 'outside-secret.txt'), 'utf8'), 'must-not-be-exposed');
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore rejects hardlink members before extracting anything', async () => {
  const f = await fixture();
  const malicious = path.join(f.root, 'malicious-hardlink');
  try {
    await mkdir(malicious);
    await writeFile(path.join(malicious, 'original.txt'), 'private');
    await import('node:fs/promises').then(({ link }) => link(
      path.join(malicious, 'original.txt'),
      path.join(malicious, 'linked.txt')
    ));
    await replaceArchive(f, malicious);
    const result = run(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /link or special filesystem entry/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore rejects parent-directory traversal in archive member names', async () => {
  const f = await fixture();
  try {
    const malicious = spawnSync('tar', [
      '--create', '--file', f.backup, '--directory', path.join(f.root, 'source'),
      '--transform=s,^photo-fixture.txt,../escaped.txt,', 'photo-fixture.txt'
    ], { encoding: 'utf8' });
    assert.equal(malicious.status, 0, malicious.stderr || '');
    const { createHash } = await import('node:crypto');
    const digest = createHash('sha256').update(await readFile(f.backup)).digest('hex');
    await writeFile(`${f.backup}.sha256`, `${digest}  ${path.basename(f.backup)}\\n`);
    const result = run(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /parent traversal|escapes staging/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
    await assert.rejects(readFile(path.join(f.root, 'escaped.txt')));
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});


test('private media restore rejects an encrypted archive above the configured temporary-copy limit', async () => {
  const f = await fixture();
  try {
    const result = run(f, { RESTORE_MAX_ENCRYPTED_ARCHIVE_BYTES: '1024' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /exceeds the configured size limit/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore rejects archives exceeding the unpacked byte budget', async () => {
  const f = await fixture();
  try {
    const result = run(f, { RESTORE_MAX_UNPACKED_MEDIA_BYTES: '1' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /configured unpacked media size limit/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore rejects one oversized member before extracting anything', async () => {
  const f = await fixture();
  try {
    const result = run(f, { RESTORE_MAX_MEDIA_FILE_BYTES: '8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /per-file size limit/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore rejects sparse tar members before extracting anything', async () => {
  const f = await fixture();
  const sparseDir = path.join(f.root, 'sparse');
  try {
    await mkdir(sparseDir);
    const sparseFile = path.join(sparseDir, 'sparse.bin');
    await writeFile(sparseFile, Buffer.from([0]));
    const resized = spawnSync('truncate', ['-s', '10485760', sparseFile]);
    assert.equal(resized.status, 0, resized.stderr?.toString());
    const packed = spawnSync('tar', ['--create', '--sparse', '--format=pax', '--file', f.backup,
      '--directory', sparseDir, 'sparse.bin']);
    assert.equal(packed.status, 0, packed.stderr?.toString());
    const { createHash } = await import('node:crypto');
    const digest = createHash('sha256').update(await readFile(f.backup)).digest('hex');
    await writeFile(`${f.backup}.sha256`, `${digest}  ${path.basename(f.backup)}\\n`);
    const result = run(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /sparse file or sparse extension/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore rejects archives exceeding the filesystem entry budget', async () => {
  const f = await fixture();
  try {
    const result = run(f, { RESTORE_MAX_MEDIA_ENTRIES: '1' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /too many filesystem entries/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore rejects invalid expansion limits', async () => {
  const f = await fixture();
  try {
    const result = run(f, { RESTORE_MAX_UNPACKED_MEDIA_BYTES: '0' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /RESTORE_MAX_UNPACKED_MEDIA_BYTES/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore rejects invalid encrypted archive size limits', async () => {
  const f = await fixture();
  try {
    const result = run(f, { RESTORE_MAX_ENCRYPTED_ARCHIVE_BYTES: '0' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /RESTORE_MAX_ENCRYPTED_ARCHIVE_BYTES/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('private media restore rejects invalid per-file expansion limits', async () => {
  const f = await fixture();
  try {
    const result = run(f, { RESTORE_MAX_MEDIA_FILE_BYTES: '0' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /RESTORE_MAX_MEDIA_FILE_BYTES/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});


test('private media restore rejects an archive that collides with the reserved restore-pending marker', async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(path.dirname(f.backup), 'source', '.vow-restore-pending'), 'archive-owned-content');
    const packed = spawnSync('tar', ['--create', '--file', f.backup, '--directory', path.join(path.dirname(f.backup), 'source'), '.']);
    assert.equal(packed.status, 0, packed.stderr?.toString());
    const { createHash } = await import('node:crypto');
    const digest = createHash('sha256').update(await readFile(f.backup)).digest('hex');
    await writeFile(`${f.backup}.sha256`, `${digest}  ${path.basename(f.backup)}\\n`);
    const result = run(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /reserved restore-pending marker path/);
    await assert.rejects(lstat(f.destination), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
