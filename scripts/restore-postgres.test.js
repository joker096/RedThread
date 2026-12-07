import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'restore-postgres.sh');

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-postgres-restore-'));
  const bin = path.join(root, 'bin');
  const archive = path.join(root, 'backup.dump.age');
  const identity = path.join(root, 'identity.txt');
  const capture = path.join(root, 'restored.dump');
  const psqlSqlCapture = path.join(root, 'restore-preflight.sql');
  await mkdir(bin);
  await writeFile(archive, 'AGE-ENCRYPTED-POSTGRES-FIXTURE');
  await writeFile(identity, 'AGE-SECRET-IDENTITY-FIXTURE');
  await chmod(archive, 0o600);
  await chmod(identity, 0o600);

  const age = path.join(bin, 'age');
  const psql = path.join(bin, 'psql');
  const pgRestore = path.join(bin, 'pg_restore');
  await writeFile(age, `#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "\${FAIL_AGE:-0}" == "1" ]]; then exit 23; fi
if [[ "\${1:-}" != "--decrypt" || "\${2:-}" != "--identity" || ! -r "\${3:-}" ]]; then
  echo "age identity descriptor was not inherited" >&2
  exit 25
fi
cat "\${3}" >/dev/null
printf 'RESTORED-PLAINTEXT-DUMP-FIXTURE'
`);
  await writeFile(psql, `#!/usr/bin/env bash
set -Eeuo pipefail
if [[ -n "\${PSQL_SQL_CAPTURE:-}" ]]; then cat > "\${PSQL_SQL_CAPTURE}"; else cat >/dev/null; fi
printf '%s\\n' "\${PSQL_RESTORE_STATE:-\${PSQL_DATABASE_NAME:-vow_restore_test}|\${PSQL_EMPTY_STATE:-0}|vow_restore_owner_fixture|false|false|false|false|false|false|true|true|true|0|1|true|vow_restore_login_fixture|false|false|false|false|false|true|false|false|false|1|true|true|true|true}"
`);
  await writeFile(pgRestore, `#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "\${FAIL_PG_RESTORE:-0}" == "1" ]]; then cat >/dev/null; exit 24; fi
cat > "\${RESTORE_CAPTURE}"
printf '%s\\n' "$*" > "\${RESTORE_ARGS_CAPTURE}"
`);
  for (const file of [age, psql, pgRestore]) await chmod(file, 0o700);
  const { createHash } = await import('node:crypto');
  const digest = createHash('sha256').update(await readFile(archive)).digest('hex');
  await writeFile(`${archive}.sha256`, `${digest}  ${path.basename(archive)}\\n`, { mode: 0o600 });
  await chmod(`${archive}.sha256`, 0o600);
  return { root, bin, archive, identity, capture, pgRestoreArgs: `${capture}.args`, psqlSqlCapture };
}

function run(f, overrides = {}) {
  return spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH || ''}`,
      TMPDIR: f.root,
      ARCHIVE_FILE: f.archive,
      AGE_IDENTITY_FILE: f.identity,
      RESTORE_DATABASE_URL: 'postgresql://staging-user:secret@example.invalid/vow_restore_test',
      RESTORE_CONFIRM_STAGING: 'I_UNDERSTAND_THIS_IS_A_DISPOSABLE_STAGING_DATABASE',
      RESTORE_OWNER_ROLE: 'vow_restore_owner_fixture',
      RESTORE_CAPTURE: f.capture,
      RESTORE_ARGS_CAPTURE: f.pgRestoreArgs,
      PSQL_SQL_CAPTURE: f.psqlSqlCapture,
      ...overrides
    }
  });
}

test('PostgreSQL restore verifies checksum, requires an empty staging DB and streams plaintext to pg_restore', async () => {
  const f = await fixture();
  try {
    const result = run(f);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(await readFile(f.capture, 'utf8'), 'RESTORED-PLAINTEXT-DUMP-FIXTURE');
    const args = await readFile(f.pgRestoreArgs, 'utf8');
    assert.match(args, /--exit-on-error/);
    assert.match(args, /--single-transaction/);
    assert.match(args, /--no-owner/);
    assert.match(args, /--no-acl/);
    assert.match(args, /--no-tablespaces/);
    assert.match(args, /--role=vow_restore_owner_fixture/);
    assert.ok(args.includes('--no-acl'));
    assert.equal(args.trim().endsWith('-'), false, 'pg_restore must read the archive from stdin without a filename');
    const files = await readdir(f.root, { recursive: true });
    assert.equal(files.some(name => name.endsWith('.tmp') || name.includes('plaintext')), false);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore preflight counts database-scoped objects outside ordinary schemas and tables', async () => {
  const f = await fixture();
  try {
    const result = run(f);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const sql = await readFile(f.psqlSqlCapture, 'utf8');
    for (const catalog of [
      'pg_event_trigger', 'pg_transform', 'pg_subscription',
      'pg_replication_origin', 'pg_parameter_acl', 'pg_seclabel'
    ]) {
      assert.match(sql, new RegExp('FROM ' + catalog + '\\b'),
        'restore preflight must count ' + catalog + ' objects');
    }
    assert.match(sql, /FROM pg_am[\s\S]+amname NOT IN/);
    assert.match(sql, /pg_auth_members m WHERE m.member = r.oid/,
      'restore owner must not inherit any role memberships');
    assert.match(sql, /pg_auth_members m WHERE m.roleid = owner_role.oid/,
      'restore owner must be granted only to the restore login');
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore refuses an owner role that inherits other roles', async () => {
  const f = await fixture();
  try {
    const state = [
      'vow_restore_test', '0', 'vow_restore_owner_fixture',
      'false', 'false', 'false', 'false', 'false', 'false', 'true', 'true', 'true',
      '1', '1', 'true', 'vow_restore_login_fixture',
      'false', 'false', 'false', 'false', 'false', 'true', 'false', 'false', 'false',
      '1', 'true', 'true', 'true', 'true'
    ].join('|');
    const result = run(f, { PSQL_RESTORE_STATE: state });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /owner role membership and privilege contract/);
    await assert.rejects(readFile(f.capture));
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore refuses an owner role granted to anyone other than the restore login', async () => {
  const f = await fixture();
  try {
    const state = [
      'vow_restore_test', '0', 'vow_restore_owner_fixture',
      'false', 'false', 'false', 'false', 'false', 'false', 'true', 'true', 'true',
      '0', '2', 'false', 'vow_restore_login_fixture',
      'false', 'false', 'false', 'false', 'false', 'true', 'false', 'false', 'false',
      '1', 'true', 'true', 'true', 'true'
    ].join('|');
    const result = run(f, { PSQL_RESTORE_STATE: state });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /owner role membership and privilege contract/);
    await assert.rejects(readFile(f.capture));
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore snapshots inputs without following symlinks and removes the private snapshot', async () => {
  const f = await fixture();
  try {
    const target = path.join(f.root, 'real-archive.dump.age');
    await writeFile(target, await readFile(f.archive), { mode: 0o600 });
    await rm(f.archive);
    const { symlink } = await import('node:fs/promises');
    await symlink(target, f.archive);
    const result = run(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Too many levels of symbolic links|Symbolic link not allowed|restore inputs must be private regular files/);
    await assert.rejects(readFile(f.capture));
    await rm(f.archive);
    await writeFile(f.archive, 'AGE-ENCRYPTED-POSTGRES-FIXTURE', { mode: 0o600 });
    const { createHash } = await import('node:crypto');
    const digest = createHash('sha256').update(await readFile(f.archive)).digest('hex');
    await writeFile(f.archive + '.sha256', digest + '  ' + path.basename(f.archive) + '\\n', { mode: 0o600 });
    const success = run(f);
    assert.equal(success.status, 0, success.stderr || success.stdout);
    const entries = await readdir(f.root);
    assert.equal(entries.some(name => name.startsWith('vow-postgres-restore.')), false,
      'the private input snapshot must be removed after restore');
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore refuses group/world-readable archive, checksum or identity files', async () => {
  const f = await fixture();
  try {
    await chmod(f.archive, 0o644);
    const archiveResult = run(f);
    assert.notEqual(archiveResult.status, 0);
    assert.match(archiveResult.stderr, /restore inputs must be private regular files/);
    await chmod(f.archive, 0o600);
    await chmod(f.identity, 0o644);
    const identityResult = run(f);
    assert.notEqual(identityResult.status, 0);
    assert.match(identityResult.stderr, /restore inputs must be private regular files/);
    await chmod(f.identity, 0o600);
    await chmod(f.archive + '.sha256', 0o644);
    const checksumResult = run(f);
    assert.notEqual(checksumResult.status, 0);
    assert.match(checksumResult.stderr, /restore inputs must be private regular files/);
    await assert.rejects(readFile(f.capture));
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore refuses a database that is not explicitly named as a Vow restore target', async () => {
  const f = await fixture();
  try {
    const result = run(f, { PSQL_DATABASE_NAME: 'vow_production' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /dedicated vow_restore_test or vow_restore_dst_/);
    await assert.rejects(readFile(f.capture));
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore refuses a non-empty target before decryption', async () => {
  const f = await fixture();
  try {
    const result = run(f, { PSQL_EMPTY_STATE: '2' });
    assert.notEqual(result.status, 0);
    await assert.rejects(readFile(f.capture));
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore rejects an archive that differs from the authenticated bundle digest', async () => {
  const f = await fixture();
  try {
    const { createHash } = await import('node:crypto');
    const expected = createHash('sha256').update('different authenticated archive').digest('hex');
    const result = run(f, { RESTORE_EXPECTED_ARCHIVE_SHA256: expected });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match the authenticated bundle manifest/);
    await assert.rejects(readFile(f.capture));
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore rejects checksum mismatch before connecting or restoring', async () => {
  const f = await fixture();
  try {
    await writeFile(f.archive, 'tampered backup');
    const result = run(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /checksum verification failed/);
    await assert.rejects(readFile(f.capture));
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore cleans up a failed decryption stream without writing a dump file', async () => {
  const f = await fixture();
  try {
    const result = run(f, { FAIL_AGE: '1' });
    assert.notEqual(result.status, 0);
    const captured = await readFile(f.capture).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    assert.ok(captured === null || captured.length === 0, 'failed decryption must not send plaintext bytes to pg_restore');
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('PostgreSQL restore propagates pg_restore failure', async () => {
  const f = await fixture();
  try {
    const result = run(f, { FAIL_PG_RESTORE: '1' });
    assert.notEqual(result.status, 0);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
