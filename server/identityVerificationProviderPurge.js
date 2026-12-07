/**
 * Didit sessions are external objects. Their erasure obligation must survive
 * local account deletion and must be completed before the local session
 * pointers are cascaded away.
 */
export async function ensureDiditErasureJobForUser(client, userId) {
  if (!client || typeof client.query !== 'function') throw new TypeError('database client is required');
  if (typeof userId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    throw new TypeError('userId must be a UUID');
  }

  const existing = await client.query(
    'SELECT status FROM identity_verification_erasure_jobs WHERE vendor_data = $1',
    [userId]
  );
  if (existing.rowCount) return { required: true, status: existing.rows[0].status };

  const handles = await client.query(
    `SELECT EXISTS (
       SELECT 1
         FROM identity_verification_session_reservations
        WHERE user_id = $1 AND status IN ('reserved', 'created')
       UNION ALL
       SELECT 1
         FROM identity_verifications
        WHERE user_id = $1 AND provider = 'didit'
       UNION ALL
       SELECT 1
         FROM identity_verification_events
        WHERE user_id = $1
     ) AS has_provider_history`,
    [userId]
  );
  if (handles.rows[0]?.has_provider_history !== true) {
    return { required: false, status: 'not_required' };
  }

  // Stable across retries and safe to send to Didit as its durable audit
  // reference. It contains only the opaque Vow account UUID.
  const instructionId = `vow-account-erasure:${userId}:g1`;
  await client.query(
    `INSERT INTO identity_verification_erasure_jobs (vendor_data, instruction_id)
     VALUES ($1, $2)
     ON CONFLICT (vendor_data) DO NOTHING`,
    [userId, instructionId]
  );
  const queued = await client.query(
    'SELECT status FROM identity_verification_erasure_jobs WHERE vendor_data = $1',
    [userId]
  );
  if (!queued.rowCount) throw new Error('didit_erasure_job_persistence_failed');
  return { required: true, status: queued.rows[0].status };
}

export async function hasDiditErasureJobForUser(client, userId) {
  if (!client || typeof client.query !== 'function') throw new TypeError('database client is required');
  if (typeof userId !== 'string' || !userId.trim()) throw new TypeError('userId is required');
  const result = await client.query(
    'SELECT 1 FROM identity_verification_erasure_jobs WHERE vendor_data = $1 LIMIT 1',
    [userId]
  );
  return result.rowCount > 0;
}

export async function hasUnpurgedIdentityProviderSessionsForUser(client, userId) {
  if (!client || typeof client.query !== 'function') throw new TypeError('database client is required');
  if (typeof userId !== 'string' || !userId.trim()) throw new TypeError('userId is required');
  const result = await client.query(
    `SELECT (
       EXISTS (
         SELECT 1
           FROM identity_verification_session_reservations
          WHERE user_id = $1 AND status IN ('reserved', 'created')
         UNION ALL
         SELECT 1
           FROM identity_verifications
          WHERE user_id = $1
            AND provider = 'didit'
            AND provider_session_id IS NOT NULL
         UNION ALL
         SELECT 1
           FROM identity_verification_events
          WHERE user_id = $1
            AND provider_session_id IS NOT NULL
       )
       OR EXISTS (
         SELECT 1 FROM identity_verification_erasure_jobs
          WHERE vendor_data = $1 AND status <> 'completed'
       )
     ) AS has_unpurged_session
     FROM (SELECT 1) AS singleton
     WHERE NOT EXISTS (
       SELECT 1 FROM identity_verification_erasure_jobs
        WHERE vendor_data = $1 AND status = 'completed'
     )`,
    [userId]
  );
  return result.rows[0]?.has_unpurged_session === true;
}
