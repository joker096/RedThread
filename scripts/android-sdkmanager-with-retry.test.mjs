import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(new URL('./android-sdkmanager-with-retry.sh', import.meta.url));

async function withSdkmanagerStub(script, callback) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vow-android-sdk-retry-'));
  const bin = path.join(directory, 'bin');
  await (await import('node:fs/promises')).mkdir(bin);
  const attemptsPath = path.join(directory, 'attempts');
  await writeFile(attemptsPath, '0');
  const stubPath = path.join(bin, 'sdkmanager');
  await writeFile(stubPath, '#!/usr/bin/env bash\n' + script);
  await chmod(stubPath, 0o700);
  try {
    await callback({ directory, bin, attemptsPath });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function runSdkmanager({ directory, bin, attemptsPath }, args = ['platform-tools']) {
  return spawnSync('bash', [scriptPath, ...args], {
    cwd: directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: bin + path.delimiter + process.env.PATH,
      RUNNER_TEMP: directory,
      ATTEMPTS_FILE: attemptsPath,
      VOW_ANDROID_SDK_RETRY_DELAY_SECONDS: '0'
    }
  });
}

test('Android SDK wrapper retries transient HTTP 429 and succeeds', async () => {
  await withSdkmanagerStub(`
count=$(cat "$ATTEMPTS_FILE")
count=$((count + 1))
printf '%s' "$count" > "$ATTEMPTS_FILE"
if [[ "$count" -eq 1 ]]; then
  echo "Warning: HTTP 429 Too Many Requests"
  exit 1
fi
echo "Installed packages"
`, async fixture => {
    const result = runSdkmanager(fixture);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.equal(await readFile(fixture.attemptsPath, 'utf8'), '2');
    assert.match(result.stdout, /Installed packages/);
  });
});

test('Android SDK wrapper does not retry deterministic package errors', async () => {
  await withSdkmanagerStub(`
count=$(cat "$ATTEMPTS_FILE")
printf '%s' "$((count + 1))" > "$ATTEMPTS_FILE"
echo "Warning: package not found"
exit 1
`, async fixture => {
    const result = runSdkmanager(fixture);
    assert.equal(result.status, 1);
    assert.equal(await readFile(fixture.attemptsPath, 'utf8'), '1');
  });
});

test('Android SDK wrapper stops after three transient repository failures', async () => {
  await withSdkmanagerStub(`
count=$(cat "$ATTEMPTS_FILE")
printf '%s' "$((count + 1))" > "$ATTEMPTS_FILE"
echo "HTTP 503 Service Unavailable"
exit 1
`, async fixture => {
    const result = runSdkmanager(fixture);
    assert.equal(result.status, 1);
    assert.equal(await readFile(fixture.attemptsPath, 'utf8'), '3');
  });
});

test('Android SDK wrapper rejects missing arguments and invalid retry delays', async () => {
  const missing = spawnSync('bash', [scriptPath], { encoding: 'utf8' });
  assert.equal(missing.status, 64);
  await withSdkmanagerStub('exit 0\n', async fixture => {
    const result = spawnSync('bash', [scriptPath, 'platform-tools'], {
      cwd: fixture.directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: fixture.bin + path.delimiter + process.env.PATH,
        RUNNER_TEMP: fixture.directory,
        VOW_ANDROID_SDK_RETRY_DELAY_SECONDS: '999'
      }
    });
    assert.equal(result.status, 64);
  });
});
