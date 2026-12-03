/**
 * Provider verification documents are external private objects. Until the
 * durable physical-purge workflow exists, account erasure must fail closed
 * while any document locator remains attached to the account.
 */
export async function findProviderVerificationDocumentForUser(client, userId, { lock = false } = {}) {
  if (!client || typeof client.query !== 'function') throw new TypeError('database client is required');
  if (typeof userId !== 'string' || !userId.trim()) throw new TypeError('userId is required');
  const result = await client.query(
    `SELECT document.id
       FROM partner_providers AS provider
       LEFT JOIN provider_verification_documents AS document
         ON document.provider_id = provider.id
      WHERE provider.user_id = $1
      ORDER BY document.id NULLS LAST
      LIMIT 1${lock ? ' FOR UPDATE OF provider' : ''}`,
    [userId]
  );
  return result.rows[0]?.id ? result.rows[0] : null;
}

export async function hasProviderVerificationDocumentsForUser(client, userId, options) {
  return Boolean(await findProviderVerificationDocumentForUser(client, userId, options));
}
