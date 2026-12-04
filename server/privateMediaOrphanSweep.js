import { constants } from 'node:fs';
import { chmod, lstat, open, readdir, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { resolvePrivatePhotoPath } from './photoPurge.js';
import { resolvePrivateVoiceIntroPath } from './voiceIntroStorage.js';
import { assertPrivateMediaStorageMount } from './privateMediaStorage.js';
import { acquirePrivateMediaObjectLock, privateMediaObjectLockKey, releasePrivateMediaObjectLock } from './privateMediaObjectLock.js';

export const PRIVATE_MEDIA_ORPHAN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PHOTO_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(?:jpg|png)$/i;
const VOICE_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.enc$/i;

function validateOptions({ olderThanMs, now }) {
  if (!Number.isSafeInteger(olderThanMs) || olderThanMs < 60 * 60 * 1000 ||
      olderThanMs > 7 * 24 * 60 * 60 * 1000 || !Number.isFinite(now)) {
    throw new TypeError('private_media_orphan_sweep_options_invalid');
  }
}

async function assertRealRoot(root, kind) {
  if (typeof root !== 'string' || !root.trim()) {
    throw new Error('private_media_orphan_storage_root_missing:' + kind);
  }
  const absolute = path.resolve(root);
  if (absolute === path.parse(absolute).root) {
    throw new Error('private_media_orphan_storage_root_unsafe:' + kind);
  }
  const info = await lstat(absolute).catch(() => null);
  if (!info?.isDirectory() || info.isSymbolicLink() || await realpath(absolute) !== absolute) {
    throw new Error('private_media_orphan_storage_root_unsafe:' + kind);
  }
  if (process.env.PRIVATE_MEDIA_REQUIRE_MOUNT === 'true' || process.env.NODE_ENV === 'production') {
    await assertPrivateMediaStorageMount(absolute);
  }
  await chmod(absolute, 0o700);
  const secured = await lstat(absolute);
  if (!secured.isDirectory() || secured.isSymbolicLink() || (secured.mode & 0o077) !== 0) {
    throw new Error('private_media_orphan_storage_root_unsafe:' + kind);
  }
  return absolute;
}

async function syncDirectory(root) {
  const handle = await open(root, constants.O_RDONLY);
  try { await handle.sync(); } finally { await handle.close(); }
}

async function sweepKind(pool, {
  mediaKind, root, now, olderThanMs, unlinkFile, summary
}) {
  const entries = await readdir(root, { withFileTypes: true });
  const photo = mediaKind === 'private_photo';
  const pattern = photo ? PHOTO_NAME : VOICE_NAME;
  for (const entry of entries) {
    const match = pattern.exec(entry.name);
    if (!match) continue;
    summary.scanned += 1;
    // A generated-looking symlink, directory, socket, or other non-regular
    // entry is not a clean orphan. Surface it as an unresolved filesystem
    // object so the scheduler cannot report a successful sweep while it stays.
    if (!entry.isFile()) {
      summary.failures += 1;
      continue;
    }
    const target = photo
      ? resolvePrivatePhotoPath(path.join(root, entry.name), root)
      : resolvePrivateVoiceIntroPath(path.join(root, entry.name), root);
    let initial;
    try { initial = await lstat(target); }
    catch (error) {
      if (error?.code === 'ENOENT') continue;
      summary.failures += 1;
      continue;
    }
    if (!initial.isFile() || initial.isSymbolicLink() || now - initial.mtimeMs < olderThanMs) {
      summary.skipped += 1;
      continue;
    }
    // Unlinking one directory entry does not erase an inode that has another
    // hardlink outside the private root. Treat aliases as an unresolved purge,
    // not as a successfully removed orphan.
    if (initial.nlink !== 1) {
      summary.failures += 1;
      continue;
    }

    const objectId = match[1].toLowerCase();
    const client = await pool.connect();
    let lockKey;
    let releaseError;
    try {
      lockKey = privateMediaObjectLockKey(mediaKind, objectId);
      await acquirePrivateMediaObjectLock(client, mediaKind, objectId);
      const references = photo
        ? await client.query(
          `SELECT
             EXISTS (SELECT 1 FROM photo_assets WHERE storage_path = $1) AS live,
             EXISTS (SELECT 1 FROM private_photo_purge_queue WHERE storage_path = $1) AS queued,
             EXISTS (
               SELECT 1
                 FROM profiles p
                 CROSS JOIN LATERAL unnest(COALESCE(p.photo_urls, ARRAY[]::text[])) AS urls(photo_url)
                WHERE lower(urls.photo_url) = lower($2)
             ) AS visible`,
          [target, '/api/photos/' + objectId]
        )
        : await client.query(
          `SELECT
             EXISTS (SELECT 1 FROM profile_voice_intros WHERE storage_path = $1) AS live,
             EXISTS (SELECT 1 FROM private_voice_intro_purge_queue WHERE storage_path = $1) AS queued,
             EXISTS (
               SELECT 1 FROM voice_intro_migration_journal
                WHERE state NOT IN ('completed', 'rolled_back')
                  AND (source_path = $1 OR staged_path = $1)
             ) AS migration`,
          [target]
        );
      const row = references.rows?.[0] || {};
      if (row.live || row.queued || row.migration || row.visible) {
        summary.skipped += 1;
        continue;
      }

      // Re-check age and type after acquiring the same per-object lock as uploads.
      // This makes a COMMIT acknowledgement loss safe: the DB reference is now
      // either visible or the original upload transaction has ended.
      let current;
      try { current = await lstat(target); }
      catch (error) {
        if (error?.code === 'ENOENT') continue;
        throw error;
      }
      if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1) {
        throw new Error('private_media_orphan_object_unsafe');
      }
      if (now - current.mtimeMs < olderThanMs) {
        summary.skipped += 1;
        continue;
      }
      try { await unlinkFile(target); }
      catch (error) { if (error?.code !== 'ENOENT') throw error; }
      summary.deleted += 1;
    } catch {
      summary.failures += 1;
    } finally {
      if (lockKey) {
        try { await releasePrivateMediaObjectLock(client, lockKey); }
        catch (error) { releaseError = error; }
      }
      client.release(releaseError);
    }
  }
  if (summary.deleted > 0) await syncDirectory(root);
}

export async function sweepPrivateMediaOrphans(pool, {
  photoStorageRoot = process.env.PHOTO_STORAGE_DIR,
  voiceIntroStorageRoot = process.env.VOICE_INTRO_STORAGE_DIR,
  olderThanMs = PRIVATE_MEDIA_ORPHAN_MAX_AGE_MS,
  now = Date.now(),
  unlinkFile = unlink
} = {}) {
  if (!pool || typeof pool.connect !== 'function' || typeof pool.query !== 'function' ||
      typeof unlinkFile !== 'function') {
    throw new TypeError('private_media_orphan_sweep_input_invalid');
  }
  validateOptions({ olderThanMs, now });
  const photoRoot = await assertRealRoot(photoStorageRoot, 'private_photo');
  const voiceRoot = await assertRealRoot(voiceIntroStorageRoot, 'private_voice_intro');
  const summary = { scanned: 0, deleted: 0, skipped: 0, failures: 0 };

  await sweepKind(pool, {
    mediaKind: 'private_photo', root: photoRoot, now, olderThanMs, unlinkFile, summary
  });

  // A migration may have written its deterministic staged object immediately
  // before recording staged_path. Do not sweep voice objects while any journal
  // row is active; normal upload orphan cleanup resumes after migration ends.
  const migration = await pool.query(
    `SELECT EXISTS (
       SELECT 1 FROM voice_intro_migration_journal
        WHERE state NOT IN ('completed', 'rolled_back')
     ) AS active`
  );
  if (!migration.rows?.[0]?.active) {
    await sweepKind(pool, {
      mediaKind: 'private_voice_intro', root: voiceRoot, now, olderThanMs, unlinkFile, summary
    });
  }
  return summary;
}
