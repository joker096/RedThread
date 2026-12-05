/**
 * Provider verification documents are external private objects. Until the
 * durable physical-purge workflow exists, account erasure must fail closed
 * while any document locator remains attached to the account.
 */
export async function findProviderVerificationDocumentForUser(client, userId) {
  if (!client || typeof client.query !== 'function') throw new TypeError('database client is required');
  // Account deletion holds gift-safety-user:<UUID> across preflight and commit.
  // Never row-lock partner_providers here: its write triggers take that advisory
  // lock after PostgreSQL has already locked the provider row, which would
  // invert the order and deadlock against this deletion transaction.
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
