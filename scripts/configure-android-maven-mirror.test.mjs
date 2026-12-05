import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./configure-android-maven-mirror.mjs', import.meta.url));
const mirror = 'https://maven-central.storage-download.googleapis.com/maven2/';

test('Android Gradle setup adds mirror before every Maven Central repository and is idempotent', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-gradle-mirror-'));
  try {
    await mkdir(path.join(root, 'app'));
    const settings = path.join(root, 'settings.gradle');
    const build = path.join(root, 'build.gradle.kts');
    await writeFile(settings, 'pluginManagement {\n  repositories {\n    google()\n    mavenCentral()\n  }\n}\ndependencyResolutionManagement {\n  repositories {\n    google(); mavenCentral()\n  }\n}\n');
    await writeFile(build, 'repositories { mavenCentral() }\n');
    await writeFile(path.join(root, 'app', 'ignored.txt'), 'mavenCentral()');
    for (let i = 0; i < 2; i++) {
      const result = spawnSync('node', [script, root], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
    const a = await readFile(settings, 'utf8');
    const b = await readFile(build, 'utf8');
    assert.equal((a.match(new RegExp(mirror, 'g')) || []).length, 2);
    assert.equal((b.match(new RegExp(mirror, 'g')) || []).length, 1);
    assert.equal((a.match(/mavenCentral\(\)/g) || []).length, 2);
    assert.equal((b.match(/mavenCentral\(\)/g) || []).length, 1);
    assert.ok(a.indexOf(mirror) < a.indexOf('mavenCentral()'));
    assert.ok(b.indexOf(mirror) < b.indexOf('mavenCentral()'));
    assert.equal(await readFile(path.join(root, 'app', 'ignored.txt'), 'utf8'), 'mavenCentral()');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Android Gradle setup fails closed when no repository declarations exist', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-gradle-mirror-empty-'));
  try {
    await writeFile(path.join(root, 'build.gradle'), 'repositories { google() }');
    const result = spawnSync('node', [script, root], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /No mavenCentral\(\) repository declarations/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
