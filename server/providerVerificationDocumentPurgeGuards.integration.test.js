import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { hasProviderVerificationDocumentsForUser } from './providerVerificationDocumentPurge.js';

const { Pool } = pg;

test('provider verification document pointers survive direct and parent-account deletes', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const userId = randomUUID();
  const nextOwnerId = randomUUID();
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
      `INSERT INTO users (id, email, role)
       VALUES ($1, $2, 'provider')`,
      [nextOwnerId, `provider-purge-next-owner-${suffix}@example.invalid`]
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
      client.query('UPDATE partner_providers SET user_id = $2 WHERE id = $1', [providerId, nextOwnerId]),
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
    ).then(value => ({ value }), error => ({ error }));

    await deletionClient.query(
      "UPDATE users SET status = 'suspended', deletion_pending_at = statement_timestamp() WHERE id = $1",
      [userId]
    );
    await deletionClient.query('COMMIT');
    await deletionClient.query('SELECT pg_advisory_unlock(hashtext($1))', [safetyLockKey]);

    const pendingInsertOutcome = await pendingInsert;
    assert.equal(pendingInsertOutcome.error?.code, '55000');
    assert.equal(pendingInsertOutcome.error?.constraint, 'provider_account_erasure_in_progress');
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
    // A pending INSERT can be blocked inside its trigger by this session lock.
    // Release it before queuing ROLLBACK on the writer connection.
    await deletionClient.query('SELECT pg_advisory_unlock(hashtext($1))', [safetyLockKey]).catch(() => {});
    await deletionClient.query('ROLLBACK').catch(() => {});
    await uploadClient.query('ROLLBACK').catch(() => {});
    deletionClient.release();
    uploadClient.release();
    await pool.query('DELETE FROM partner_providers WHERE id = $1', [providerId]).catch(() => {});
    await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    await pool.end();
  }
});



test('account erasure preflight does not deadlock with a provider ownership update waiting for its advisory lock', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  const deletionClient = await pool.connect();
  const transferClient = await pool.connect();
  const monitorClient = await pool.connect();
  const ownerId = randomUUID();
  const nextOwnerId = randomUUID();
  const providerId = randomUUID();
  const suffix = randomUUID();
  const safetyLockKey = `gift-safety-user:${ownerId}`;
  let deletionLockHeld = false;
  let stage = 'connect';
  const at = async (name, work) => {
    stage = name;
    return await work;
  };
  try {
    // Bound every SQL wait below the node:test deadline so a lock regression
    // fails at the blocking statement and leaves time for diagnostics/cleanup.
    await Promise.all([deletionClient, transferClient, monitorClient].map(client =>
      client.query("SET lock_timeout = '5s'; SET statement_timeout = '8s'")
    ));
    stage = 'fixture setup';
    await at('insert original owner', deletionClient.query(
      "INSERT INTO users (id, email, role) VALUES ($1, $2, 'provider')",
      [ownerId, `provider-delete-lock-a-${suffix}@example.invalid`]
    ));
    await at('insert next owner', deletionClient.query(
      "INSERT INTO users (id, email, role) VALUES ($1, $2, 'provider')",
      [nextOwnerId, `provider-delete-lock-b-${suffix}@example.invalid`]
    ));
    await at('insert provider fixture', deletionClient.query(
      `INSERT INTO partner_providers
         (id, user_id, category, business_name, country, city)
       VALUES ($1, $2, 'other', 'Deletion lock-order fixture', 'ZZ', 'Fixture')`,
      [providerId, ownerId]
    ));
    // The account endpoint marks deletion_pending while holding this lock.
    // Prepare that committed state before the competing UPDATE takes the
    // provider row lock; changing the user row afterwards would introduce an
    // unrelated FK/row-lock interaction into this lock-order regression.
    await at('mark account deletion pending', deletionClient.query(
      "UPDATE users SET status = 'suspended', deletion_pending_at = statement_timestamp() WHERE id = $1",
      [ownerId]
    ));

    await at('acquire deletion advisory lock', deletionClient.query('SELECT pg_advisory_lock(hashtext($1))', [safetyLockKey]));
    deletionLockHeld = true;
    await at('begin ownership transfer', transferClient.query('BEGIN'));
    const transfer = transferClient.query(
      'UPDATE partner_providers SET user_id = $2 WHERE id = $1',
      [providerId, nextOwnerId]
    ).then(value => ({ value }), error => ({ error }));

    stage = 'wait for provider UPDATE to block';
    let waiting = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const result = await monitorClient.query(
        `SELECT EXISTS (
           SELECT 1 FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND query LIKE 'UPDATE partner_providers SET user_id%'
         ) AS waiting`
      );
      if (result.rows[0]?.waiting === true) {
        waiting = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(waiting, true, 'provider update must hold its row lock while waiting for the account advisory lock');

    await at('begin deletion preflight transaction', deletionClient.query('BEGIN'));
    assert.equal(
      await at('run non-locking provider document preflight', hasProviderVerificationDocumentsForUser(deletionClient, ownerId)),
      false,
      'the advisory lock serializes document insertion and ownership changes; preflight must not row-lock the provider'
    );
    await at('commit deletion preflight', deletionClient.query('COMMIT'));
    await at('release deletion advisory lock', deletionClient.query('SELECT pg_advisory_unlock(hashtext($1))', [safetyLockKey]));
    deletionLockHeld = false;

    const transferOutcome = await at('await ownership transfer trigger outcome', transfer);
    assert.equal(transferOutcome.error?.code, '55000');
    assert.equal(transferOutcome.error?.constraint, 'provider_account_erasure_in_progress');
    await transferClient.query('ROLLBACK');

    const preservedOwner = await at('verify original provider owner', monitorClient.query(
      'SELECT user_id FROM partner_providers WHERE id = $1',
      [providerId]
    ));
    assert.equal(preservedOwner.rows[0]?.user_id, ownerId);
  } catch (error) {
    // Only synthetic fixture identifiers and lock state are emitted.
    const activity = await monitorClient.query(
      `SELECT pid, state, wait_event_type, wait_event,
              left(query, 180) AS query
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
        ORDER BY pid`
    ).catch(diagnosticError => ({ rows: [{ diagnostic_error: diagnosticError.code || diagnosticError.message }] }));
    console.error('[provider erasure lock-order test]', JSON.stringify({ stage, activity: activity.rows }));
    throw error;
  } finally {
    // Release the session lock before waiting on the transfer connection. Its
    // UPDATE may still be blocked inside the trigger on this exact lock.
    if (deletionLockHeld) {
      await deletionClient.query('SELECT pg_advisory_unlock(hashtext($1))', [safetyLockKey]).catch(() => {});
    }
    // Roll back the deletion transaction next so any row locks it owns are
    // released before the transfer connection is drained.
    await deletionClient.query('ROLLBACK').catch(() => {});
    await transferClient.query('ROLLBACK').catch(() => {});
    // All three pool connections are checked out by this test. Use the
    // already-held deletion client for fixture cleanup; pool.query() would
    // wait forever for a free connection until these clients are released.
    await deletionClient.query('DELETE FROM partner_providers WHERE id = $1', [providerId]).catch(() => {});
    await deletionClient.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ownerId, nextOwnerId]]).catch(() => {});
    deletionClient.release();
    transferClient.release();
    monitorClient.release();
    await pool.end();
  }
});

test('provider ownership transfer rechecks document pointers after waiting for the upload lock', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  const uploadClient = await pool.connect();
  const transferClient = await pool.connect();
  const monitorClient = await pool.connect();
  const ownerId = randomUUID();
  const nextOwnerId = randomUUID();
  const providerId = randomUUID();
  const documentId = randomUUID();
  const suffix = randomUUID();
  const safetyLockKey = `gift-safety-user:${ownerId}`;
  let uploadCommitted = false;
  try {
    await uploadClient.query(
      "INSERT INTO users (id, email, role) VALUES ($1, $2, 'provider')",
      [ownerId, `provider-owner-race-a-${suffix}@example.invalid`]
    );
    await uploadClient.query(
      "INSERT INTO users (id, email, role) VALUES ($1, $2, 'provider')",
      [nextOwnerId, `provider-owner-race-b-${suffix}@example.invalid`]
    );
    await uploadClient.query(
      `INSERT INTO partner_providers
         (id, user_id, category, business_name, country, city)
       VALUES ($1, $2, 'other', 'Owner race fixture', 'ZZ', 'Fixture')`,
      [providerId, ownerId]
    );

    // The document writer acquires the old owner's transaction advisory lock
    // and publishes an uncommitted locator before the ownership update starts.
    await uploadClient.query('BEGIN');
    await uploadClient.query(
      `INSERT INTO provider_verification_documents
         (id, provider_id, document_type, private_storage_key)
       VALUES ($1, $2, 'other', $3)`,
      [documentId, providerId, `fixture/private/provider-documents/${documentId}`]
    );

    await transferClient.query('BEGIN');
    const transfer = transferClient.query(
      'UPDATE partner_providers SET user_id = $2 WHERE id = $1',
      [providerId, nextOwnerId]
    );

    // Wait until PostgreSQL confirms that the transfer is blocked on a lock;
    // this makes the race deterministic rather than relying on a fixed sleep.
    let waiting = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const result = await monitorClient.query(
        `SELECT EXISTS (
           SELECT 1
             FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND query LIKE 'UPDATE partner_providers SET user_id%'
         ) AS waiting`
      );
      if (result.rows[0]?.waiting === true) {
        waiting = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(waiting, true, 'ownership update must wait behind the document insert lock');

    await uploadClient.query('COMMIT');
    uploadCommitted = true;
    await assert.rejects(
      transfer,
      error => error.code === '55000' &&
        error.constraint === 'provider_verification_document_purge_required',
      'ownership transfer must recheck committed document pointers after obtaining the lock'
    );
    await transferClient.query('ROLLBACK');

    const preserved = await monitorClient.query(
      `SELECT provider.user_id, document.private_storage_key
         FROM partner_providers AS provider
         JOIN provider_verification_documents AS document
           ON document.provider_id = provider.id
        WHERE provider.id = $1 AND document.id = $2`,
      [providerId, documentId]
    );
    assert.deepEqual(preserved.rows, [{
      user_id: ownerId,
      private_storage_key: `fixture/private/provider-documents/${documentId}`
    }]);
  } finally {
    await uploadClient.query('ROLLBACK').catch(() => {});
    await transferClient.query('ROLLBACK').catch(() => {});
    uploadClient.release();
    transferClient.release();
    // The schema intentionally blocks deletion of committed provider-document
    // locators. CI owns a disposable PostgreSQL database, so only a superuser
    // test connection may disable triggers briefly to clean this unique fixture.
    if (uploadCommitted) {
      const privilege = await monitorClient.query(
        'SELECT rolsuper FROM pg_roles WHERE rolname = current_user'
      ).catch(() => ({ rows: [] }));
      if (privilege.rows[0]?.rolsuper === true) {
        await monitorClient.query('SET session_replication_role = replica');
        await monitorClient.query(
          'DELETE FROM provider_verification_documents WHERE id = $1',
          [documentId]
        );
        await monitorClient.query('DELETE FROM partner_providers WHERE id = $1', [providerId]);
        await monitorClient.query(
          'DELETE FROM users WHERE id = ANY($1::uuid[])',
          [[ownerId, nextOwnerId]]
        );
        await monitorClient.query('SET session_replication_role = origin');
      }
    }
    monitorClient.release();
    await pool.end();
  }
});
