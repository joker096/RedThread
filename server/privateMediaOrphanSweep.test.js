import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, utimes, access, symlink, link, chmod, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sweepPrivateMediaOrphans, PRIVATE_MEDIA_ORPHAN_MAX_AGE_MS } from './privateMediaOrphanSweep.js';

const photoId = '123e4567-e89b-42d3-a456-426614174101';
const voiceId = '123e4567-e89b-42d3-a456-426614174102';

async function fixture() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vow-media-orphan-'));
  const photoRoot = path.join(base, 'photos');
  const voiceRoot = path.join(base, 'voice');
  await mkdir(photoRoot, { mode: 0o700 });
  await mkdir(voiceRoot, { mode: 0o700 });
  return { base, photoRoot, voiceRoot };
}

async function ageFile(filePath, now = Date.now()) {
  const old = new Date(now - PRIVATE_MEDIA_ORPHAN_MAX_AGE_MS - 60_000);
  await utimes(filePath, old, old);
}

function makePool({
  photoLive = [], photoQueued = [], photoVisible = [], voiceLive = [], voiceQueued = [],
  voiceMigration = [], voiceMigrationActive = false, failReferenceQuery = false
} = {}) {
  const calls = [];
  const pool = {
    calls,
    async query(sql) {
      calls.push({ scope: 'pool', sql });
      if (sql.includes('voice_intro_migration_journal')) {
        return { rows: [{ active: voiceMigrationActive }] };
      }
      throw new Error('unexpected_pool_query');
    },
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push({ scope: 'client', sql, values });
          if (sql.includes('pg_advisory_lock')) return { rows: [] };
          if (sql.includes('pg_advisory_unlock')) return { rows: [{ released: true }] };
          if (failReferenceQuery) throw new Error('database_unavailable');
          if (sql.includes('FROM photo_assets')) {
            return { rows: [{
              live: photoLive.includes(values[0]),
              queued: photoQueued.includes(values[0]),
              visible: photoVisible.some(url => url.toLowerCase() === String(values[1]).toLowerCase())
            }] };
          }
          if (sql.includes('FROM profile_voice_intros')) {
            return { rows: [{
              live: voiceLive.includes(values[0]),
              queued: voiceQueued.includes(values[0]),
              migration: voiceMigration.includes(values[0])
            }] };
          }
          throw new Error('unexpected_client_query');
        },
        release(error) { calls.push({ scope: 'release', error: error?.message || null }); }
      };
    }
  };
  return pool;
}

test('orphan sweep enforces private permissions on both media roots', async () => {
  const f = await fixture();
  try {
    await chmod(f.photoRoot, 0o755);
    await chmod(f.voiceRoot, 0o750);
    const result = await sweepPrivateMediaOrphans(makePool(), {
      photoStorageRoot: f.photoRoot,
      voiceIntroStorageRoot: f.voiceRoot
    });
    assert.deepEqual(result, { scanned: 0, deleted: 0, skipped: 0, failures: 0 });
    assert.equal((await stat(f.photoRoot)).mode & 0o077, 0);
    assert.equal((await stat(f.voiceRoot)).mode & 0o077, 0);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('orphan sweep removes only stale unreferenced generated photo and voice objects', async () => {
  const f = await fixture();
  try {
    const photoPath = path.join(f.photoRoot, photoId + '.jpg');
    const voicePath = path.join(f.voiceRoot, voiceId + '.enc');
    await writeFile(photoPath, 'orphan photo');
    await writeFile(voicePath, 'orphan encrypted voice');
    await ageFile(photoPath);
    await ageFile(voicePath);
    const pool = makePool();
    const result = await sweepPrivateMediaOrphans(pool, {
      photoStorageRoot: f.photoRoot,
      voiceIntroStorageRoot: f.voiceRoot
    });
    assert.deepEqual(result, { scanned: 2, deleted: 2, skipped: 0, failures: 0 });
    await assert.rejects(access(photoPath), { code: 'ENOENT' });
    await assert.rejects(access(voicePath), { code: 'ENOENT' });
    const lockCalls = pool.calls.filter(call => call.sql?.includes('pg_advisory_lock'));
    assert.equal(lockCalls.length, 2);
    assert.ok(lockCalls.some(call => call.values[0] === 'private-media-upload:private_photo:' + photoId));
    assert.ok(lockCalls.some(call => call.values[0] === 'private-media-upload:private_voice_intro:' + voiceId));
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('orphan sweep preserves live media and files already assigned to purge queues', async () => {
  const f = await fixture();
  try {
    const photoPath = path.join(f.photoRoot, photoId + '.png');
    const voicePath = path.join(f.voiceRoot, voiceId + '.enc');
    await writeFile(photoPath, 'live photo');
    await writeFile(voicePath, 'queued voice');
    await ageFile(photoPath);
    await ageFile(voicePath);
    const pool = makePool({ photoLive: [photoPath], voiceQueued: [voicePath] });
    const result = await sweepPrivateMediaOrphans(pool, {
      photoStorageRoot: f.photoRoot,
      voiceIntroStorageRoot: f.voiceRoot
    });
    assert.deepEqual(result, { scanned: 2, deleted: 0, skipped: 2, failures: 0 });
    await access(photoPath);
    await access(voicePath);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('orphan sweep preserves photo files still referenced by profile visibility URLs', async () => {
  const f = await fixture();
  try {
    const photoPath = path.join(f.photoRoot, photoId + '.jpg');
    await writeFile(photoPath, 'profile-visible photo');
    await ageFile(photoPath);
    const pool = makePool({ photoVisible: ['/api/photos/' + photoId.toUpperCase()] });
    const result = await sweepPrivateMediaOrphans(pool, {
      photoStorageRoot: f.photoRoot,
      voiceIntroStorageRoot: f.voiceRoot
    });
    assert.deepEqual(result, { scanned: 1, deleted: 0, skipped: 1, failures: 0 });
    await access(photoPath);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('orphan sweep preserves migration journal objects and pauses voice sweep during an active migration', async () => {
  const f = await fixture();
  try {
    const voicePath = path.join(f.voiceRoot, voiceId + '.enc');
    await writeFile(voicePath, 'migration stage');
    await ageFile(voicePath);
    const pool = makePool({ voiceMigration: [voicePath] });
    const result = await sweepPrivateMediaOrphans(pool, {
      photoStorageRoot: f.photoRoot,
      voiceIntroStorageRoot: f.voiceRoot
    });
    assert.deepEqual(result, { scanned: 1, deleted: 0, skipped: 1, failures: 0 });
    await access(voicePath);

    const activePool = makePool({ voiceMigrationActive: true });
    const activeResult = await sweepPrivateMediaOrphans(activePool, {
      photoStorageRoot: f.photoRoot,
      voiceIntroStorageRoot: f.voiceRoot
    });
    assert.deepEqual(activeResult, { scanned: 0, deleted: 0, skipped: 0, failures: 0 });
    await access(voicePath);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('orphan sweep ignores recent files until the upload grace period has elapsed', async () => {
  const f = await fixture();
  try {
    const photoPath = path.join(f.photoRoot, photoId + '.jpg');
    await writeFile(photoPath, 'recent upload');
    const pool = makePool();
    const result = await sweepPrivateMediaOrphans(pool, {
      photoStorageRoot: f.photoRoot,
      voiceIntroStorageRoot: f.voiceRoot
    });
    assert.deepEqual(result, { scanned: 1, deleted: 0, skipped: 1, failures: 0 });
    assert.equal(pool.calls.some(call => call.sql?.includes('pg_advisory_lock')), false);
    await access(photoPath);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('orphan sweep refuses hardlinked objects because unlinking one name cannot prove physical absence', async () => {
  const f = await fixture();
  try {
    const photoPath = path.join(f.photoRoot, photoId + '.jpg');
    const externalAlias = path.join(f.base, 'external-photo-copy.jpg');
    await writeFile(photoPath, 'orphan photo with external alias');
    await ageFile(photoPath);
    await link(photoPath, externalAlias);
    const result = await sweepPrivateMediaOrphans(makePool(), {
      photoStorageRoot: f.photoRoot,
      voiceIntroStorageRoot: f.voiceRoot
    });
    assert.deepEqual(result, { scanned: 1, deleted: 0, skipped: 0, failures: 1 });
    await access(photoPath);
    await access(externalAlias);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('orphan sweep reports UUID-shaped symlinks and directories as failures', async () => {
  const f = await fixture();
  try {
    const external = path.join(f.base, 'external-photo-target.jpg');
    const photoLink = path.join(f.photoRoot, photoId + '.jpg');
    const voiceDirectory = path.join(f.voiceRoot, voiceId + '.enc');
    await writeFile(external, 'must not be followed');
    await symlink(external, photoLink);
    await mkdir(voiceDirectory);

    const result = await sweepPrivateMediaOrphans(makePool(), {
      photoStorageRoot: f.photoRoot,
      voiceIntroStorageRoot: f.voiceRoot
    });

    assert.deepEqual(result, { scanned: 2, deleted: 0, skipped: 0, failures: 2 });
    await access(photoLink);
    await access(external);
    await access(voiceDirectory);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('orphan sweep fails closed on database errors and symlinked roots', async () => {
  const f = await fixture();
  try {
    const photoPath = path.join(f.photoRoot, photoId + '.jpg');
    await writeFile(photoPath, 'must remain');
    await ageFile(photoPath);
    const failed = await sweepPrivateMediaOrphans(makePool({ failReferenceQuery: true }), {
      photoStorageRoot: f.photoRoot,
      voiceIntroStorageRoot: f.voiceRoot
    });
    assert.deepEqual(failed, { scanned: 1, deleted: 0, skipped: 0, failures: 1 });
    await access(photoPath);

    const linkedRoot = path.join(f.base, 'linked-photos');
    await symlink(f.photoRoot, linkedRoot, 'dir');
    await assert.rejects(
      sweepPrivateMediaOrphans(makePool(), {
        photoStorageRoot: linkedRoot,
        voiceIntroStorageRoot: f.voiceRoot
      }),
      /private_media_orphan_storage_root_unsafe:private_photo/
    );
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});
