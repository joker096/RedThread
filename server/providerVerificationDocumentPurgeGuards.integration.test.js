import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;

test('provider verification document pointers survive direct and parent-account deletes', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const userId = randomUUID();
  const providerId = randomUUID();
  const documentId = randomUUID();
  const suffix = randomUUID();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO users (id, email, role)
       VALUES ($1, $2, 'provider')`,
      [userId, `provider-purge-guard-${suffix}@example.invalid`]
    );
    await client.query(
      `INSERT INTO partner_providers
         (id, user_id, category, business_name, country, city)
       VALUES ($1, $2, 'other', 'Purge guard fixture', 'ZZ', 'Fixture')`,
      [providerId, userId]
    );
    await client.query(
      `INSERT INTO provider_verification_documents
         (id, provider_id, document_type, private_storage_key)
       VALUES ($1, $2, 'other', $3)`,
      [documentId, providerId, `fixture/private/provider-documents/${documentId}`]
    );

    // Metadata review may proceed, but the only locator and its owner
    // cannot be rewritten before a durable physical-purge workflow exists.
    await client.query(
      "UPDATE provider_verification_documents SET review_status = 'approved', expires_at = DATE '2030-01-01' WHERE id = $1",
      [documentId]
    );
    for (const [label, sql, values] of [
      [
        'storage-key UPDATE',
        'UPDATE provider_verification_documents SET private_storage_key = $2 WHERE id = $1',
        [documentId, `fixture/private/provider-documents/replaced-${documentId}`]
      ],
      [
        'provider-owner UPDATE',
        'UPDATE provider_verification_documents SET provider_id = $2 WHERE id = $1',
        [documentId, randomUUID()]
      ]
    ]) {
      await client.query('SAVEPOINT before_rejected_provider_document_locator_update');
      await assert.rejects(
        client.query(sql, values),
        error => error.code === '55000' &&
          error.constraint === 'provider_verification_document_purge_required',
        label + ' must preserve the only external-object locator'
      );
      await client.query('ROLLBACK TO SAVEPOINT before_rejected_provider_document_locator_update');
      await client.query('RELEASE SAVEPOINT before_rejected_provider_document_locator_update');
    }
    await client.query('SAVEPOINT before_rejected_provider_owner_transfer');
    await assert.rejects(
      client.query('UPDATE partner_providers SET user_id = $2 WHERE id = $1', [providerId, randomUUID()]),
      error => error.code === '55000' &&
        error.constraint === 'provider_verification_document_purge_required',
      'provider ownership must not transfer while identity documents remain attached'
    );
    await client.query('ROLLBACK TO SAVEPOINT before_rejected_provider_owner_transfer');
    await client.query('RELEASE SAVEPOINT before_rejected_provider_owner_transfer');

    const preservedLocator = await client.query(
      'SELECT provider_id, private_storage_key, review_status, expires_at FROM provider_verification_documents WHERE id = $1',
      [documentId]
    );
    assert.deepEqual(preservedLocator.rows[0], {
      provider_id: providerId,
      private_storage_key: `fixture/private/provider-documents/${documentId}`,
      review_status: 'approved',
      expires_at: new Date('2030-01-01T00:00:00.000Z')
    });

    const attempts = [
      ['direct document DELETE', `DELETE FROM provider_verification_documents WHERE id = $1`, [documentId]],
      ['provider DELETE CASCADE', `DELETE FROM partner_providers WHERE id = $1`, [providerId]],
      ['provider owner DELETE', `DELETE FROM users WHERE id = $1`, [userId]]
    ];
    for (const [label, sql, values] of attempts) {
      await client.query('SAVEPOINT before_rejected_provider_document_delete');
      await assert.rejects(
        client.query(sql, values),
        error => error.code === '55000' &&
          error.constraint === 'provider_verification_document_purge_required',
        label + ' must preserve the only external-object locator'
      );
      await client.query('ROLLBACK TO SAVEPOINT before_rejected_provider_document_delete');
      await client.query('RELEASE SAVEPOINT before_rejected_provider_document_delete');
    }
    // TRUNCATE bypasses row-level DELETE triggers. Both the child table and
    // the provider parent (including CASCADE) must retain their pointers.
    const truncateAttempts = [
      ['document TRUNCATE', 'TRUNCATE provider_verification_documents'],
      ['provider TRUNCATE CASCADE', 'TRUNCATE partner_providers CASCADE']
    ];
    for (const [label, sql] of truncateAttempts) {
      await client.query('SAVEPOINT before_rejected_provider_document_truncate');
      await assert.rejects(
        client.query(sql),
        error => error.code === '55000' &&
          error.constraint === 'provider_verification_document_purge_required',
        label + ' must preserve private-object locator rows'
      );
      await client.query('ROLLBACK TO SAVEPOINT before_rejected_provider_document_truncate');
      await client.query('RELEASE SAVEPOINT before_rejected_provider_document_truncate');
    }
    const stillPresent = await client.query(
      'SELECT id FROM provider_verification_documents WHERE id = $1',
      [documentId]
    );
    assert.equal(stillPresent.rowCount, 1, 'TRUNCATE attempts must not remove the document pointer');

    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
});


test('provider creation and document attachment serialize with account erasure', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const deletionClient = await pool.connect();
  const uploadClient = await pool.connect();
  const userId = randomUUID();
  const providerId = randomUUID();
  const documentId = randomUUID();
  const suffix = randomUUID();
  const safetyLockKey = `gift-safety-user:${userId}`;
  try {
    await deletionClient.query(
      "INSERT INTO users (id, email, role) VALUES ($1, $2, 'provider')",
      [userId, `provider-erasure-lock-${suffix}@example.invalid`]
    );
    await deletionClient.query(
      `INSERT INTO partner_providers
         (id, user_id, category, business_name, country, city)
       VALUES ($1, $2, 'other', 'Erasure lock fixture', 'ZZ', 'Fixture')`,
      [providerId, userId]
    );

    // Match the account endpoint's session-level lock. A document writer must
    // wait for this lock, then observe the committed deletion-pending state.
    await deletionClient.query('SELECT pg_advisory_lock(hashtext($1))', [safetyLockKey]);
    await uploadClient.query('BEGIN');
    const pendingInsert = uploadClient.query(
      `INSERT INTO provider_verification_documents
         (id, provider_id, document_type, private_storage_key)
       VALUES ($1, $2, 'other', $3)`,
      [documentId, providerId, `fixture/private/provider-documents/${documentId}`]
    );

    await deletionClient.query(
      "UPDATE users SET status = 'suspended', deletion_pending_at = statement_timestamp() WHERE id = $1",
      [userId]
    );
    await deletionClient.query('COMMIT');
    await deletionClient.query('SELECT pg_advisory_unlock(hashtext($1))', [safetyLockKey]);

    await assert.rejects(
      pendingInsert,
      error => error.code === '55000' &&
        error.constraint === 'provider_account_erasure_in_progress'
    );
    await uploadClient.query('ROLLBACK');

    await assert.rejects(
      uploadClient.query(
        `INSERT INTO provider_verification_documents
           (id, provider_id, document_type, private_storage_key)
         VALUES ($1, $2, 'other', $3)`,
        [documentId, providerId, `fixture/private/provider-documents/${documentId}`]
      ),
      error => error.code === '55000' &&
        error.constraint === 'provider_account_erasure_in_progress'
    );

    await assert.rejects(
      uploadClient.query(
        `INSERT INTO partner_providers
           (id, user_id, category, business_name, country, city)
         VALUES ($1, $2, 'other', 'Late provider fixture', 'ZZ', 'Fixture')`,
        [randomUUID(), userId]
      ),
      error => error.code === '55000' &&
        error.constraint === 'provider_account_erasure_in_progress'
    );
    const absent = await deletionClient.query(
      'SELECT id FROM provider_verification_documents WHERE id = $1',
      [documentId]
    );
    assert.equal(absent.rowCount, 0);
  } finally {
    await deletionClient.query('ROLLBACK').catch(() => {});
    await uploadClient.query('ROLLBACK').catch(() => {});
    await deletionClient.query('SELECT pg_advisory_unlock(hashtext($1))', [safetyLockKey]).catch(() => {});
    deletionClient.release();
    uploadClient.release();
    await pool.query('DELETE FROM partner_providers WHERE id = $1', [providerId]).catch(() => {});
    await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    await pool.end();
  }
});
