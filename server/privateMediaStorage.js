import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const FILE_NAMES = Object.freeze({
  private_photo: new RegExp('^' + UUID + '\\.(?:jpg|png)$', 'i'),
  private_voice_intro: new RegExp('^' + UUID + '\\.enc$', 'i')
});

export async function assertPrivateMediaStorageMount(storageRoot) {
  if (typeof storageRoot !== 'string' || !storageRoot.trim()) {
    throw new TypeError('private_media_storage_root_required');
  }
  const expected = path.resolve(storageRoot);
  let mountInfo;
  try { mountInfo = await readFile('/proc/self/mountinfo', 'utf8'); }
  catch { throw new Error('private_media_storage_mount_check_failed'); }
  const mountPoints = mountInfo.split('\n').flatMap(line => {
    const fields = line.split(' ');
    if (fields.length < 5) return [];
    const decoded = fields[4].replace(/\\([0-7]{3})/g, (_match, octal) =>
      String.fromCharCode(Number.parseInt(octal, 8))
    );
    return [decoded];
  });
  if (!mountPoints.includes(expected)) {
    throw new Error('private_media_storage_mount_missing');
  }
  return true;
}

export async function ensurePrivateMediaStorageRoot(storageRoot, {
  create = false, mode = 0o700,
  requireMount = process.env.PRIVATE_MEDIA_REQUIRE_MOUNT === 'true' || process.env.NODE_ENV === 'production'
} = {}) {
  if (typeof storageRoot !== 'string' || !storageRoot.trim()) {
    throw new TypeError('private_media_storage_root_required');
  }
  const root = path.resolve(storageRoot);
  if (requireMount) await assertPrivateMediaStorageMount(root);
  const parsed = path.parse(root);
  if (root === parsed.root) throw new Error('private_media_storage_root_unsafe');
  const segments = root.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  const rootInfo = await lstat(current);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error('private_media_storage_root_unsafe');
  }
  for (const segment of segments) {
    current = path.join(current, segment);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (error?.code !== 'ENOENT' || !create) throw error;
      try { await mkdir(current, { mode }); }
      catch (mkdirError) { if (mkdirError?.code !== 'EEXIST') throw mkdirError; }
      info = await lstat(current);
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error('private_media_storage_root_unsafe');
    }
  }
  if (await realpath(root) !== root) {
    throw new Error('private_media_storage_root_unsafe');
  }
  if (create) await chmod(root, mode);
  return root;
}

async function syncPrivateMediaDirectory(root) {
  const directory = await open(root, constants.O_RDONLY);
  try { await directory.sync(); } finally { await directory.close(); }
}

/**
 * Publish a generated private-media object durably before its database reference
 * can be committed. Both file contents and the containing directory entry are
 * fsynced; partial files are removed only when they have a single link. Unsafe
 * hardlinked objects are retained for explicit investigation.
 */
export async function writePrivateMediaFileDurably({
  filePath, storageRoot, mediaKind, bytes,
  statFile = lstat,
  unlinkFile = unlink,
  syncDirectory = syncPrivateMediaDirectory
} = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 ||
      !Object.hasOwn(FILE_NAMES, mediaKind) ||
      typeof filePath !== 'string' || !filePath.trim()) {
    throw new TypeError('private_media_durable_write_input_invalid');
  }
  const root = await ensurePrivateMediaStorageRoot(storageRoot);
  const target = path.resolve(filePath);
  if (path.dirname(target) !== root || !FILE_NAMES[mediaKind].test(path.basename(target))) {
    throw new Error('private_media_durable_write_path_invalid');
  }

  let handle;
  let created = false;
  try {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      (constants.O_NOFOLLOW || 0);
    handle = await open(target, flags, 0o600);
    created = true;
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;

    await syncDirectory(root);
    return target;
  } catch (error) {
    await handle?.close().catch(() => {});
    if (created) {
      let removed = false;
      try {
        const stat = await statFile(target);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
          const cleanupError = new Error('private_media_partial_write_not_single_link');
          cleanupError.code = 'PRIVATE_MEDIA_PARTIAL_WRITE_UNSAFE';
          error.cleanupError = cleanupError;
        } else {
          await unlinkFile(target);
          removed = true;
        }
      } catch (cleanupError) {
        if (cleanupError?.code !== 'ENOENT') error.cleanupError = cleanupError;
      }
      if (removed) await syncDirectory(root).catch(() => {});
    }
    throw error;
  }
}
