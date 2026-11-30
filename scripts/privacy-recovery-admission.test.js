import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'privacy-recovery-admission.sh');
const writerUid = process.getuid?.() ?? 1000;
const writerPrimaryGid = process.getgid?.() ?? writerUid;
const writerGid = 65534;
const sudo = process.getuid?.() === 0 ? [] : ['sudo', '-n'];
const rootAvailable = process.getuid?.() === 0 || spawnSync('sudo', ['-n', 'true'], { encoding: 'utf8' }).status === 0;
const setprivAvailable = spawnSync('setpriv', ['--version'], { encoding: 'utf8' }).status === 0;
const setfaclAvailable = spawnSync('setfacl', ['--version'], { encoding: 'utf8' }).status === 0;
const canRun = rootAvailable && setprivAvailable && writerUid !== 0;

function runRoot(args, options = {}) {
  return spawnSync(...(sudo.length ? ['sudo', ['-n', ...args]] : [args[0], args.slice(1)]), { encoding: 'utf8', ...options });
}

async function fixture({
  drain = `#!/usr/bin/env bash
set -eu
exit 0
`,
  resume = `#!/usr/bin/env bash
set -eu
exit 0
`
} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-privacy-admission-'));
  const admissionDir = path.join(root, 'admission');
  const lock = path.join(admissionDir, 'writers.lock');
  const drainPath = path.join(root, 'drain');
  const resumePath = path.join(root, 'resume');
  const marker = lock + '.maintenance';
  await writeFile(drainPath, drain);
  await writeFile(resumePath, resume);
  const rootOwner = runRoot(['chown', `0:${writerGid}`, root]);
  assert.equal(rootOwner.status, 0, rootOwner.stderr);
  const rootMode = runRoot(['chmod', '2750', root]);
  assert.equal(rootMode.status, 0, rootMode.stderr);
  const admissionCreate = runRoot(['install', '-d', '-o', '0', '-g', String(writerGid), '-m', '2750', admissionDir]);
  assert.equal(admissionCreate.status, 0, admissionCreate.stderr);
  const lockCreate = runRoot(['install', '-o', '0', '-g', String(writerGid), '-m', '0640', '/dev/null', lock]);
  assert.equal(lockCreate.status, 0, lockCreate.stderr);
  const drainOwner = runRoot(['chown', '0:0', drainPath]);
  assert.equal(drainOwner.status, 0, drainOwner.stderr);
  const drainMode = runRoot(['chmod', '0755', drainPath]);
  assert.equal(drainMode.status, 0, drainMode.stderr);
  const resumeOwner = runRoot(['chown', '0:0', resumePath]);
  assert.equal(resumeOwner.status, 0, resumeOwner.stderr);
  const resumeMode = runRoot(['chmod', '0755', resumePath]);
  assert.equal(resumeMode.status, 0, resumeMode.stderr);
  return { root, lock, drainPath, resumePath, marker };
}

function commandFor(f, mode, command, extra = {}) {
  const env = {
    PRIVACY_RECOVERY_WRITER_LOCK_FILE: f.lock,
    PRIVACY_RECOVERY_WRITER_GID: String(writerGid),
    PRIVACY_RECOVERY_DRAIN_EXECUTABLE: f.drainPath,
    PRIVACY_RECOVERY_RESUME_EXECUTABLE: f.resumePath,
    PRIVACY_RECOVERY_LOCK_TIMEOUT_SECONDS: '1',
    ...extra
  };
  const envArgs = Object.entries(env).map(([key, value]) => `${key}=${value}`);
  if (mode === 'writer') {
    return [...sudo, 'setpriv', '--reuid', String(writerUid), '--regid', String(writerPrimaryGid), '--groups', String(writerGid), '--', 'env', ...envArgs, 'bash', script, mode, '--', ...command];
  }
  return [...sudo, 'env', ...envArgs, 'bash', script, mode, '--', ...command];
}

function run(f, mode, command, extra = {}) {
  return spawnSync(commandFor(f, mode, command, extra)[0], commandFor(f, mode, command, extra).slice(1), {
    encoding: 'utf8',
    timeout: 5000
  });
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function waitForChildExit(child, label, expected = { code: 0 }) {
  const validate = (code, signal) => {
    const matched = Object.hasOwn(expected, 'signal')
      ? signal === expected.signal
      : code === expected.code && signal === null;
    return matched ? null : new Error(`${label} exited unexpectedly: code=${code} signal=${signal}`);
  };
  if (child.exitCode !== null || child.signalCode !== null) {
    const error = validate(child.exitCode, child.signalCode);
    return error ? Promise.reject(error) : Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      const error = validate(code, signal);
      if (error) reject(error);
      else resolve();
    });
  });
}

async function waitForPath(target, timeoutMs = 3000, asRoot = false) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (asRoot) {
      const result = runRoot(['test', '-e', target]);
      if (result.status === 0) return;
      if (result.status !== 1) throw new Error(result.stderr || 'root path check failed');
    } else {
      try {
        await lstat(target);
        return;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    await delay(10);
  }
  throw new Error('timed out waiting for writer signal: ' + target);
}

async function cleanup(f) {
  if (!f) return;
  runRoot(['rm', '-rf', '--', f.root]);
}

test('cross-UID admission integration requires root and setpriv', { skip: !canRun }, async t => {
  t.diagnostic(`writer runs as unprivileged UID ${writerUid} with supplementary GID ${writerGid}; lock is root:${writerGid} mode 0640; lock directory is root:${writerGid} mode 2750`);

  await t.test('writer rejects admission after the root-owned sticky maintenance marker exists', async () => {
    const f = await fixture();
    try {
      const created = runRoot(['install', '-d', '-o', '0', '-g', String(writerGid), '-m', '2750', f.marker]);
      assert.equal(created.status, 0, created.stderr);
      const result = run(f, 'writer', ['true']);
      assert.equal(result.status, 75, result.stderr);
      assert.match(result.stderr, /admission is closed/);
    } finally {
      await cleanup(f);
    }
  });

  await t.test('unprivileged writer holds shared lock for its complete command lifetime', async () => {
    const f = await fixture();
    let writer;
    const readyFile = `${f.root}.writer-ready`;
    try {
      const args = commandFor(f, 'writer', ['bash', '-c', 'printf ready > "$READY_FILE"; sleep 1'], { READY_FILE: readyFile });
      writer = spawn(args[0], args.slice(1), { stdio: 'ignore' });
      await waitForPath(readyFile);
      const blocked = runRoot(['flock', '-n', '-x', f.lock, '-c', 'true']);
      assert.notEqual(blocked.status, 0, 'root maintenance must not acquire EX while the service writer holds SH');
      await waitForChildExit(writer, 'writer');
      const available = runRoot(['flock', '-n', '-x', f.lock, '-c', 'true']);
      assert.equal(available.status, 0, available.stderr);
    } finally {
      if (writer && writer.exitCode === null) writer.kill('SIGKILL');
      runRoot(['rm', '-f', '--', readyFile]);
      await cleanup(f);
    }
  });

  await t.test('root maintenance creates a group-visible marker before its critical command', async () => {
    const f = await fixture({
      drain: `#!/usr/bin/env bash
set -eu
test -d "$PRIVACY_RECOVERY_WRITER_LOCK_FILE.maintenance"
if setpriv --reuid ${writerUid} --regid ${writerPrimaryGid} --groups ${writerGid} -- env PRIVACY_RECOVERY_WRITER_LOCK_FILE="$PRIVACY_RECOVERY_WRITER_LOCK_FILE" PRIVACY_RECOVERY_WRITER_GID="$PRIVACY_RECOVERY_WRITER_GID" bash "${script}" writer -- true; then exit 91; else status=$?; fi
test "$status" -eq 75
`
    });
    const output = path.join(f.root + '.critical-output');
    try {
      const result = run(f, 'maintenance', ['bash', '-c', 'printf activated > "$CRITICAL_OUTPUT"'], { CRITICAL_OUTPUT: output });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(runRoot(['test', '-d', f.marker]).status, 0);
      const markerStat = runRoot(['stat', '-Lc', '%u:%g:%a', f.marker]);
      assert.equal(markerStat.stdout.trim(), `0:${writerGid}:2750`);
      const blocked = run(f, 'writer', ['true']);
      assert.equal(blocked.status, 75, blocked.stderr);
    } finally {
      runRoot(['rm', '-f', '--', output]);
      await cleanup(f);
    }
  });

  await t.test('maintenance failure leaves the sticky marker and never runs critical work', async () => {
    const f = await fixture({ drain: `#!/usr/bin/env bash
exit 44
` });
    const output = `${f.root}.unsafe-output`;
    try {
      const result = run(f, 'maintenance', ['bash', '-c', 'echo unsafe > "$CRITICAL_OUTPUT"'], { CRITICAL_OUTPUT: output });
      assert.notEqual(result.status, 0);
      assert.equal(runRoot(['test', '-d', f.marker]).status, 0);
      assert.equal(runRoot(['test', '-e', output]).status, 1);
      const blocked = run(f, 'writer', ['true']);
      assert.equal(blocked.status, 75, blocked.stderr);
    } finally {
      await cleanup(f);
    }
  });

  await t.test('root maintenance cannot acquire EX while an unprivileged writer remains active', async () => {
    const f = await fixture();
    let writer;
    const readyFile = `${f.root}.writer-ready`;
    try {
      const args = commandFor(f, 'writer', ['bash', '-c', 'printf ready > "$READY_FILE"; sleep 3'], { READY_FILE: readyFile });
      writer = spawn(args[0], args.slice(1), { stdio: 'ignore' });
      await waitForPath(readyFile);
      const result = run(f, 'maintenance', ['true'], { PRIVACY_RECOVERY_LOCK_TIMEOUT_SECONDS: '0.1' });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /did not drain/);
      assert.equal(runRoot(['test', '-d', f.marker]).status, 0);
      const blocked = run(f, 'writer', ['true']);
      assert.equal(blocked.status, 75, blocked.stderr);
    } finally {
      if (writer && writer.exitCode === null) writer.kill('SIGKILL');
      runRoot(['rm', '-f', '--', readyFile]);
      await cleanup(f);
    }
  });
  await t.test('rejects malformed numeric writer GIDs before opening the lock', async () => {
    const f = await fixture();
    try {
      for (const invalidGid of ['0', '-1', '65534x', '1.5']) {
        const result = run(f, 'writer', ['true'], { PRIVACY_RECOVERY_WRITER_GID: invalidGid });
        assert.equal(result.status, 1, `unexpected result for GID ${JSON.stringify(invalidGid)}: ${result.stderr}`);
        assert.match(result.stderr, /writer group ID must be a positive numeric GID/);
      }
    } finally {
      await cleanup(f);
    }
  });

  await t.test('rejects a writer whose supplementary groups omit the configured GID', async t => {
    if (!setfaclAvailable) {
      t.skip('setfacl is required to isolate the group-membership check from directory traversal permissions');
      return;
    }
    const f = await fixture();
    try {
      // Grant this UID path traversal/read access through ACLs without adding
      // the configured GID to its supplementary groups. This makes the helper
      // reach and exercise its explicit id -G membership check.
      for (const directory of [f.root, path.dirname(f.lock)]) {
        const acl = runRoot(['setfacl', '-m', `u:${writerUid}:rx`, directory]);
        assert.equal(acl.status, 0, acl.stderr);
      }
      const lockAcl = runRoot(['setfacl', '-m', `u:${writerUid}:r--`, f.lock]);
      assert.equal(lockAcl.status, 0, lockAcl.stderr);
      const env = {
        PRIVACY_RECOVERY_WRITER_LOCK_FILE: f.lock,
        PRIVACY_RECOVERY_WRITER_GID: String(writerGid),
        PRIVACY_RECOVERY_DRAIN_EXECUTABLE: f.drainPath,
        PRIVACY_RECOVERY_LOCK_TIMEOUT_SECONDS: '1'
      };
      const envArgs = Object.entries(env).map(([key, value]) => `${key}=${value}`);
      const args = [...sudo, 'setpriv', '--reuid', String(writerUid), '--regid', String(writerPrimaryGid),
        '--groups', '65533', '--', 'env', ...envArgs, 'bash', script, 'writer', '--', 'true'];
      const result = spawnSync(args[0], args.slice(1), { encoding: 'utf8', timeout: 5000 });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /not a member of the configured shared group/);
    } finally {
      await cleanup(f);
    }
  });

  await t.test('rejects a symlink substituted for the lock file', async () => {
    const f = await fixture();
    const target = path.join(f.root, 'alternate-lock');
    try {
      const created = runRoot(['install', '-o', '0', '-g', String(writerGid), '-m', '0640', '/dev/null', target]);
      assert.equal(created.status, 0, created.stderr);
      const removed = runRoot(['rm', '-f', '--', f.lock]);
      assert.equal(removed.status, 0, removed.stderr);
      const linked = runRoot(['ln', '-s', '--', target, f.lock]);
      assert.equal(linked.status, 0, linked.stderr);
      const result = run(f, 'writer', ['true']);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /absolute regular non-symlink file/);
    } finally {
      await cleanup(f);
    }
  });

  await t.test('rejects a symlinked maintenance marker instead of treating it as an ordinary marker', async () => {
    const f = await fixture();
    const target = path.join(f.root, 'marker-target');
    try {
      const created = runRoot(['install', '-d', '-o', '0', '-g', String(writerGid), '-m', '2750', target]);
      assert.equal(created.status, 0, created.stderr);
      const linked = runRoot(['ln', '-s', '--', target, f.marker]);
      assert.equal(linked.status, 0, linked.stderr);
      const result = run(f, 'writer', ['true']);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /maintenance marker must not be a symlink/);
    } finally {
      await cleanup(f);
    }
  });

  await t.test('rejects lock inode replacement between initial stat and descriptor open', async () => {
    const f = await fixture();
    const binDir = await mkdtemp(path.join(os.tmpdir(), 'vow-privacy-admission-bin-'));
    const statWrapper = path.join(binDir, 'stat');
    const replacement = path.join(path.dirname(f.lock), 'replacement-lock');
    const swappedFlag = path.join(binDir, 'swapped');
    try {
      const created = runRoot(['install', '-o', '0', '-g', String(writerGid), '-m', '0640', '/dev/null', replacement]);
      assert.equal(created.status, 0, created.stderr);
      await writeFile(statWrapper, `#!/usr/bin/env bash
set -eu
/usr/bin/stat "$@"
if [[ "$*" == *"$LOCK_PATH"* && ! -e "$SWAPPED_FLAG" ]]; then
  /usr/bin/sudo -n mv -- "$REPLACEMENT_LOCK" "$LOCK_PATH"
  : > "$SWAPPED_FLAG"
fi
`);
      const owner = runRoot(['chown', '0:0', statWrapper]);
      assert.equal(owner.status, 0, owner.stderr);
      const executable = runRoot(['chmod', '0755', statWrapper]);
      assert.equal(executable.status, 0, executable.stderr);
      const result = run(f, 'writer', ['true'], {
        PATH: `${binDir}:/usr/bin:/bin`,
        LOCK_PATH: f.lock,
        REPLACEMENT_LOCK: replacement,
        SWAPPED_FLAG: swappedFlag
      });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /lock changed while opening/);
      assert.equal(runRoot(['test', '-f', f.lock]).status, 0);
      assert.equal(runRoot(['test', '-e', replacement]).status, 1);
    } finally {
      await cleanup(f);
      await rm(binDir, { recursive: true, force: true });
    }
  });


  await t.test('SIGKILL during the maintenance critical command releases the flock but preserves the sticky marker', async () => {
    const f = await fixture();
    let maintenance;
    const criticalReady = path.join(f.root, 'critical-ready');
    try {
      const args = commandFor(f, 'maintenance', [
        'bash', '-c',
        'printf ready > "$CRITICAL_READY"; while :; do sleep 1; done'
      ], { CRITICAL_READY: criticalReady });
      maintenance = spawn(args[0], args.slice(1), { stdio: 'ignore', detached: true });
      await waitForPath(f.marker, 3000, true);
      await waitForPath(criticalReady, 3000, true);
      const killed = runRoot(['kill', '-KILL', '--', '-' + String(maintenance.pid)]);
      assert.equal(killed.status, 0, killed.stderr || 'root must terminate the maintenance process group with SIGKILL');
      await waitForChildExit(maintenance, 'maintenance', { signal: 'SIGKILL' });

      assert.equal(runRoot(['test', '-d', f.marker]).status, 0, 'SIGKILL must not remove the durable maintenance marker');
      const writer = run(f, 'writer', ['true']);
      assert.equal(writer.status, 75, writer.stderr);

      const released = runRoot(['flock', '-n', '-x', f.lock, '-c', 'true']);
      assert.equal(released.status, 0, released.stderr || 'kernel must release the exclusive flock after process death');
    } finally {
      if (maintenance && maintenance.exitCode === null && maintenance.signalCode === null) {
        runRoot(['kill', '-KILL', '--', '-' + String(maintenance.pid)]);
      }
      await cleanup(f);
    }
  });

  await t.test('snapshot mode quiesces writers until both capture commands finish, then reopens admission', async () => {
    const f = await fixture({
      resume: `#!/usr/bin/env bash
set -eu
[[ -d "$PRIVACY_RECOVERY_WRITER_LOCK_FILE.maintenance" ]]
if flock -n -s "$PRIVACY_RECOVERY_WRITER_LOCK_FILE" -c true; then
  echo "resume controller ran after exclusive lock release" >&2
  exit 44
fi
printf ready > "$RESUME_READY"
`
    });
    let snapshot;
    let writer;
    const snapshotReady = path.join(f.root, 'snapshot-ready');
    const resumeReady = path.join(f.root, 'resume-ready');
    const writerReady = f.root + '.writer-ready';
    try {
      const snapshotArgs = commandFor(f, 'snapshot', [
        'bash', '-c', 'printf ready > "$SNAPSHOT_READY"; sleep 1'
      ], { SNAPSHOT_READY: snapshotReady, RESUME_READY: resumeReady });
      snapshot = spawn(snapshotArgs[0], snapshotArgs.slice(1), { stdio: 'ignore' });
      await waitForPath(f.marker, 3000, true);
      await waitForPath(snapshotReady, 3000, true);

      const writerArgs = commandFor(f, 'writer', [
        'bash', '-c', 'printf ready > "$WRITER_READY"'
      ], { WRITER_READY: writerReady });
      writer = spawn(writerArgs[0], writerArgs.slice(1), { stdio: 'ignore' });
      await delay(100);
      assert.equal(runRoot(['test', '-e', writerReady]).status, 1,
        'a new writer must not enter while the exclusive snapshot lock is held');

      await waitForChildExit(snapshot, 'snapshot');
      await waitForPath(resumeReady, 3000, true);
      await waitForPath(writerReady, 3000, true);
      assert.equal(runRoot(['test', '-d', f.marker]).status, 1,
        'successful snapshot must remove its marker before releasing the exclusive lock');
      await waitForChildExit(writer, 'writer');
    } finally {
      if (snapshot && snapshot.exitCode === null) snapshot.kill('SIGKILL');
      if (writer && writer.exitCode === null) writer.kill('SIGKILL');
      runRoot(['rm', '-f', '--', writerReady]);
      await cleanup(f);
    }
  });

  await t.test('snapshot resume failure recloses admission and leaves a sticky marker', async () => {
    const f = await fixture({ resume: `#!/usr/bin/env bash
set -eu
exit 44
` });
    try {
      const result = run(f, 'snapshot', ['true']);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /writer resume controller failed/);
      assert.equal(runRoot(['test', '-d', f.marker]).status, 0,
        'failed resume must leave writer admission closed');
      const writer = run(f, 'writer', ['true']);
      assert.equal(writer.status, 75, writer.stderr);
    } finally {
      await cleanup(f);
    }
  });

  await t.test('failed snapshot preserves its marker and rejects subsequent writers', async () => {
    const f = await fixture();
    try {
      const result = run(f, 'snapshot', ['bash', '-c', 'exit 44']);
      assert.equal(result.status, 44, result.stderr);
      assert.equal(runRoot(['test', '-d', f.marker]).status, 0,
        'failed snapshot must leave admission closed for operator review');
      const writer = run(f, 'writer', ['true']);
      assert.equal(writer.status, 75, writer.stderr);
    } finally {
      await cleanup(f);
    }
  });

  await t.test('safe snapshot preflight abort resumes writers and reopens admission without creating a backup', async () => {
    const resumeReady = path.join(os.tmpdir(), 'vow-safe-preflight-resume-' + process.pid);
    const f = await fixture({
      resume: `#!/usr/bin/env bash
set -eu
[[ -d "$PRIVACY_RECOVERY_WRITER_LOCK_FILE.maintenance" ]]
if flock -n -s "$PRIVACY_RECOVERY_WRITER_LOCK_FILE" -c true; then
  echo "resume controller ran after exclusive lock release" >&2
  exit 44
fi
printf ready > "${resumeReady}"
`
    });
    try {
      const result = run(f, 'snapshot', ['bash', '-c', 'exit 78']);
      assert.equal(result.status, 78, result.stderr);
      assert.equal(runRoot(['test', '-d', f.marker]).status, 1,
        'safe preflight abort must remove the maintenance marker after successful resume');
      await waitForPath(resumeReady, 3000, true);
      const writer = run(f, 'writer', ['true']);
      assert.equal(writer.status, 0, writer.stderr);
    } finally {
      runRoot(['rm', '-f', '--', resumeReady]);
      await cleanup(f);
    }
  });

  await t.test('safe snapshot preflight abort keeps admission closed if writer resume fails', async () => {
    const f = await fixture({
      resume: `#!/usr/bin/env bash
exit 44
`
    });
    try {
      const result = run(f, 'snapshot', ['bash', '-c', 'exit 78']);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /writer resume failed after safe preflight abort/);
      assert.equal(runRoot(['test', '-d', f.marker]).status, 0);
      const writer = run(f, 'writer', ['true']);
      assert.equal(writer.status, 75, writer.stderr);
    } finally {
      await cleanup(f);
    }
  });

  await t.test('maintenance rejects writable, hard-linked and symlinked drain controllers', async () => {
    for (const scenario of ['writable', 'hardlink', 'symlink']) {
      const f = await fixture();
      const alternate = path.join(f.root, 'alternate-drain');
      try {
        if (scenario === 'writable') {
          const mode = runRoot(['chmod', '0775', f.drainPath]);
          assert.equal(mode.status, 0, mode.stderr);
        } else if (scenario === 'hardlink') {
          const linked = runRoot(['ln', '--', f.drainPath, alternate]);
          assert.equal(linked.status, 0, linked.stderr);
        } else {
          const moved = runRoot(['mv', '--', f.drainPath, alternate]);
          assert.equal(moved.status, 0, moved.stderr);
          const linked = runRoot(['ln', '-s', '--', alternate, f.drainPath]);
          assert.equal(linked.status, 0, linked.stderr);
        }
        const result = run(f, 'maintenance', ['true']);
        assert.equal(result.status, 1, `${scenario}: ${result.stderr}`);
        if (scenario === 'symlink') {
          assert.match(result.stderr, /drain controller must be an absolute regular executable non-symlink file/);
        } else {
          assert.match(result.stderr, /drain controller must be root-owned, singly-linked, executable and not group\/world writable/);
        }
        assert.equal(runRoot(['test', '-d', f.marker]).status, 0, 'failed validation must leave admission closed');
      } finally {
        await cleanup(f);
      }
    }
  });
});