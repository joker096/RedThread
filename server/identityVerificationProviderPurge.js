/**
 * Didit owns a separate verification-session object. The local session ID is
 * the only durable handle currently available to request its deletion.
 * A reservation is also retained: a timeout may have created a remote session
 * even when the response (and session_id) was lost.
 */
export async function hasUnpurgedIdentityProviderSessionsForUser(client, userId) {
  if (!client || typeof client.query !== 'function') throw new TypeError('database client is required');
  if (typeof userId !== 'string' || !userId.trim()) throw new TypeError('userId is required');
  const result = await client.query(
    `SELECT EXISTS (
       SELECT 1
         FROM identity_verification_session_reservations
        WHERE user_id = $1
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
     ) AS has_unpurged_session`,
    [userId]
  );
  return result.rows[0]?.has_unpurged_session === true;
}
