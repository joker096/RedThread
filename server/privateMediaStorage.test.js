import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { link, lstat, mkdtemp, mkdir, rm, readFile, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertPrivateMediaStorageMount, ensurePrivateMediaStorageRoot, writePrivateMediaFileDurably } from './privateMediaStorage.js';

const photoId = '123e4567-e89b-42d3-a456-426614174121';
const voiceId = '123e4567-e89b-42d3-a456-426614174122';

test('private media root is created component-by-component with private permissions', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vow-private-root-'));
  const root = path.join(base, 'private', 'media');
  try {
    assert.equal(await ensurePrivateMediaStorageRoot(root, { create: true }), root);
    const info = await stat(root);
    assert.equal(info.mode & 0o777, 0o700);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('durable media writer publishes photo and voice files with mode 0600', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vow-private-write-'));
  const root = path.join(base, 'media');
  try {
    await ensurePrivateMediaStorageRoot(root, { create: true });
    const photoPath = path.join(root, photoId + '.jpg');
    const voicePath = path.join(root, voiceId + '.enc');
    await writePrivateMediaFileDurably({
      filePath: photoPath, storageRoot: root, mediaKind: 'private_photo', bytes: Buffer.from('photo bytes')
    });
    await writePrivateMediaFileDurably({
      filePath: voicePath, storageRoot: root, mediaKind: 'private_voice_intro', bytes: Buffer.from('encrypted voice')
    });
    assert.equal((await stat(photoPath)).mode & 0o777, 0o600);
    assert.equal((await stat(voicePath)).mode & 0o777, 0o600);
    assert.equal((await readFile(photoPath)).toString(), 'photo bytes');
    assert.equal((await readFile(voicePath)).toString(), 'encrypted voice');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('durable media writer never overwrites existing objects or accepts path escapes', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vow-private-write-'));
  const root = path.join(base, 'media');
  try {
    await ensurePrivateMediaStorageRoot(root, { create: true });
    const existing = path.join(root, photoId + '.png');
    await writeFile(existing, 'original');
    await assert.rejects(
      writePrivateMediaFileDurably({
        filePath: existing, storageRoot: root, mediaKind: 'private_photo', bytes: Buffer.from('replacement')
      }),
      { code: 'EEXIST' }
    );
    assert.equal((await readFile(existing)).toString(), 'original');
    await assert.rejects(
      writePrivateMediaFileDurably({
        filePath: path.join(base, photoId + '.jpg'), storageRoot: root,
        mediaKind: 'private_photo', bytes: Buffer.from('outside')
      }),
      /private_media_durable_write_path_invalid/
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('private media root refuses the filesystem root', async () => {
  const filesystemRoot = path.parse(path.resolve('/')).root;
  await assert.rejects(
    ensurePrivateMediaStorageRoot(filesystemRoot, { create: true }),
    /private_media_storage_root_unsafe/
  );
});

test('private media root rejects symlinked path components', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vow-private-root-'));
  try {
    const real = path.join(base, 'real');
    const linked = path.join(base, 'linked');
    await mkdir(real);
    await symlink(real, linked, 'dir');
    await assert.rejects(
      ensurePrivateMediaStorageRoot(path.join(linked, 'media'), { create: true }),
      /private_media_storage_root_unsafe/
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});


test('partial private-media cleanup preserves a hardlinked object for investigation', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vow-private-hardlink-'));
  const root = path.join(base, 'media');
  const target = path.join(root, photoId + '.jpg');
  const alias = path.join(base, 'outside-alias');
  let unlinkCalls = 0;
  try {
    await ensurePrivateMediaStorageRoot(root, { create: true });
    await assert.rejects(
      writePrivateMediaFileDurably({
        filePath: target,
        storageRoot: root,
        mediaKind: 'private_photo',
        bytes: Buffer.from('private bytes'),
        unlinkFile: async filePath => { unlinkCalls += 1; await unlink(filePath); },
        syncDirectory: async () => {
          await link(target, alias);
          throw new Error('directory sync failed');
        }
      }),
      error => error.message === 'directory sync failed' &&
        error.cleanupError?.code === 'PRIVATE_MEDIA_PARTIAL_WRITE_UNSAFE'
    );
    assert.equal(unlinkCalls, 0);
    assert.equal((await lstat(target)).nlink, 2);
    assert.equal((await readFile(alias)).toString(), 'private bytes');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});


test('production private-media readiness requires the configured path to be an actual mountpoint', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vow-private-mount-'));
  const root = path.join(base, 'media');
  try {
    await mkdir(root);
    await assert.rejects(
      ensurePrivateMediaStorageRoot(root, { requireMount: true }),
      /private_media_storage_mount_missing/
    );
    assert.equal(await assertPrivateMediaStorageMount('/proc'), true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});


test('production API validates and privatizes media mounts before listening', () => {
  const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  const rootGuard = source.indexOf("if (process.env.PRIVATE_MEDIA_REQUIRE_MOUNT === 'true' || process.env.NODE_ENV === 'production')");
  const photoReady = source.indexOf('await ensurePrivateMediaStorageRoot(photoStorageDir, { create: true, mode: 0o700 })', rootGuard);
  const voiceReady = source.indexOf('await ensurePrivateVoiceIntroStorageDirectory()', rootGuard);
  const listen = source.indexOf("const server = app.listen");
  assert.ok(rootGuard >= 0 && photoReady > rootGuard && voiceReady > photoReady);
  assert.ok(listen > voiceReady, 'the API must not accept traffic before both mounted roots are validated');
});
