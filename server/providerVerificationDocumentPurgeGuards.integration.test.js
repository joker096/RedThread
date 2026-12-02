import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;

test('provider verification document pointers survive direct and cascading deletes', {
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

    const attempts = [
      ['direct document DELETE', `DELETE FROM provider_verification_documents WHERE id = $1`, [documentId]],
      ['provider DELETE CASCADE', `DELETE FROM partner_providers WHERE id = $1`, [providerId]],
      ['owner DELETE CASCADE', `DELETE FROM users WHERE id = $1`, [userId]]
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
    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
});
