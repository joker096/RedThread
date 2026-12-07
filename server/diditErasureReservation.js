/**
 * Persist a provider session locator even when account erasure won the race
 * against the external Didit create call. This locator lets the erasure worker
 * reconcile the late session without restoring a live identity-verification
 * link or making the account active again.
 */
export async function recordDiditSessionDuringErasure(client, {
  reservationId,
  userId,
  environment,
  sessionId
} = {}) {
  if (!client || typeof client.query !== 'function') {
    throw new TypeError('database client is required');
  }
  for (const [name, value] of Object.entries({ reservationId, userId, sessionId })) {
    if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
      throw new TypeError(`${name} must be a UUID`);
    }
  }
  if (!['sandbox', 'live'].includes(environment)) {
    throw new TypeError('environment must be sandbox or live');
  }

  const updated = await client.query(
    `UPDATE identity_verification_session_reservations
        SET provider_session_id = $2,
            status = 'created',
            provider_confirmed_at = statement_timestamp()
      WHERE id = $1 AND user_id = $3 AND environment = $4 AND status = 'reserved'
      RETURNING id`,
    [reservationId, sessionId, userId, environment]
  );
  if (!updated.rowCount) {
    const existing = await client.query(
      `SELECT status, provider_session_id
         FROM identity_verification_session_reservations
        WHERE id = $1 AND user_id = $2`,
      [reservationId, userId]
    );
    if (existing.rows[0]?.status !== 'created' ||
        existing.rows[0]?.provider_session_id !== sessionId) {
      return false;
    }
  }

  await client.query(
    'SELECT public.reopen_identity_verification_erasure_job_for_late_session($1)',
    [userId]
  );
  return true;
}
