/**
 * Provider verification documents are external private objects. Until the
 * durable physical-purge workflow exists, account erasure must fail closed
 * while any document locator remains attached to the account.
 */
export async function findProviderVerificationDocumentForUser(client, userId) {
  if (!client || typeof client.query !== 'function') throw new TypeError('database client is required');
  // Account deletion takes gift-safety-user:<UUID> before external side effects
  // and again transactionally before its final recheck/commit. Provider write
  // triggers take that advisory lock after PostgreSQL has locked the provider
  // row. Never row-lock partner_providers here: the shared advisory lock already
  // serializes both paths, and a row lock would invert their order and deadlock.
  if (typeof userId !== 'string' || !userId.trim()) throw new TypeError('userId is required');
  const result = await client.query(
    `SELECT document.id
       FROM partner_providers AS provider
       LEFT JOIN provider_verification_documents AS document
         ON document.provider_id = provider.id
      WHERE provider.user_id = $1
      ORDER BY document.id NULLS LAST
      LIMIT 1`,
    [userId]
  );
  return result.rows[0]?.id ? result.rows[0] : null;
}

export async function hasProviderVerificationDocumentsForUser(client, userId) {
  return Boolean(await findProviderVerificationDocumentForUser(client, userId));
}
