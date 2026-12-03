import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(new URL('./gradle-build-with-retry.sh', import.meta.url));

async function withGradleStub(script, callback) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vow-gradle-retry-'));
  try {
    const attemptsPath = path.join(directory, 'attempts');
    await writeFile(attemptsPath, '0');
    await writeFile(path.join(directory, 'gradlew'), '#!/usr/bin/env bash\n' + script);
    await chmod(path.join(directory, 'gradlew'), 0o700);
    await callback({ directory, attemptsPath });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function runBuild(directory) {
  return spawnSync('bash', [scriptPath, 'assembleDebug'], {
    cwd: directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      RUNNER_TEMP: directory,
      VOW_GRADLE_RETRY_DELAY_SECONDS: '0'
    }
  });
}

test('Gradle wrapper retries a transient Maven Central 429 and succeeds on the next attempt', async () => {
  await withGradleStub(`
count=$(cat "$ATTEMPTS_FILE")
count=$((count + 1))
printf '%s' "$count" > "$ATTEMPTS_FILE"
if [[ "$count" -eq 1 ]]; then
  echo "Could not GET artifact. Received status code 429 from Maven Central"
  exit 1
fi
echo "BUILD SUCCESSFUL"
exit 0
`, async ({ directory, attemptsPath }) => {
    const result = runBuildWithEnv(directory, attemptsPath);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.equal(await readFile(attemptsPath, 'utf8'), '2');
    assert.match(result.stdout, /Received status code 429/);
    assert.match(result.stdout, /BUILD SUCCESSFUL/);
  });
});

test('Gradle wrapper does not retry deterministic build failures', async () => {
  await withGradleStub(`
count=$(cat "$ATTEMPTS_FILE")
count=$((count + 1))
printf '%s' "$count" > "$ATTEMPTS_FILE"
echo "Compilation failed: unresolved symbol"
exit 7
`, async ({ directory, attemptsPath }) => {
    const result = runBuildWithEnv(directory, attemptsPath);
    assert.equal(result.status, 7);
    assert.equal(await readFile(attemptsPath, 'utf8'), '1');
  });
});

test('Gradle wrapper stops after three transient repository failures', async () => {
  await withGradleStub(`
count=$(cat "$ATTEMPTS_FILE")
count=$((count + 1))
printf '%s' "$count" > "$ATTEMPTS_FILE"
echo "Received status code 503 from repository"
exit 1
`, async ({ directory, attemptsPath }) => {
    const result = runBuildWithEnv(directory, attemptsPath);
    assert.equal(result.status, 1);
    assert.equal(await readFile(attemptsPath, 'utf8'), '3');
  });
});

test('Gradle wrapper rejects invalid task and retry delay arguments', async () => {
  const task = spawnSync('bash', [scriptPath, '../danger'], { encoding: 'utf8' });
  assert.equal(task.status, 64);
  await withGradleStub('exit 0\n', async ({ directory }) => {
    const result = spawnSync('bash', [scriptPath, 'assembleDebug'], {
      cwd: directory,
      encoding: 'utf8',
      env: { ...process.env, RUNNER_TEMP: directory, VOW_GRADLE_RETRY_DELAY_SECONDS: '999' }
    });
    assert.equal(result.status, 64);
  });
});

function runBuildWithEnv(directory, attemptsPath) {
  return spawnSync('bash', [scriptPath, 'assembleDebug'], {
    cwd: directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      RUNNER_TEMP: directory,
      ATTEMPTS_FILE: attemptsPath,
      VOW_GRADLE_RETRY_DELAY_SECONDS: '0'
    }
  });
}
