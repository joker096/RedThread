const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MEDIA_KINDS = new Set(['private_photo', 'private_voice_intro']);

export function privateMediaObjectLockKey(mediaKind, objectId) {
  if (!MEDIA_KINDS.has(mediaKind) || typeof objectId !== 'string' || !UUID_V4.test(objectId)) {
    throw new TypeError('private_media_object_lock_identity_invalid');
  }
  return 'private-media-upload:' + mediaKind + ':' + objectId.toLowerCase();
}

export async function acquirePrivateMediaObjectLock(client, mediaKind, objectId) {
  if (!client || typeof client.query !== 'function') {
    throw new TypeError('private_media_object_lock_client_required');
  }
  const lockKey = privateMediaObjectLockKey(mediaKind, objectId);
  await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [lockKey]);
  return lockKey;
}

export async function releasePrivateMediaObjectLock(client, lockKey) {
  if (!client || typeof client.query !== 'function' ||
      typeof lockKey !== 'string' || !lockKey.startsWith('private-media-upload:')) {
    throw new TypeError('private_media_object_lock_release_invalid');
  }
  const result = await client.query(
    'SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS released',
    [lockKey]
  );
  if (result.rows?.[0]?.released !== true) {
    throw new Error('private_media_object_lock_not_held');
  }
  return true;
}
