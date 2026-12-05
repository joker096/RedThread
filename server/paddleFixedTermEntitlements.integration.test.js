import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { readFile } from 'node:fs/promises';

const { Pool } = pg;


test('migration 282 never carries stale premium_until into a lifetime conversion', async () => {
  const migration = await readFile(
    new URL('./migrations/282_replace_lifetime_premium_with_one_year_terms.sql', import.meta.url),
    'utf8'
  );
  assert.ok(migration.includes('WHEN owner.paddle_subscription_id IS NOT NULL'));
  assert.ok(migration.includes("AND lower(COALESCE(owner.paddle_subscription_status, '')) IN ('active', 'trialing')"));
  assert.ok(migration.includes('THEN owner.premium_until'));
  assert.ok(migration.includes('OR owner.premium_until IS NOT NULL'));
  assert.ok(migration.includes('AND term.expires_at > statement_timestamp()'));
  assert.doesNotMatch(migration,
    /GREATEST\s*\(\s*COALESCE\s*\(\s*owner\.premium_until/);
});

test('migration 282 enforces finite fixed-term Premium provenance and runtime least privilege', {
  skip: !process.env.DATABASE_URL,
  timeout: 10_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  try {
    const table = await client.query(
      `SELECT to_regclass('public.paddle_fixed_term_entitlements') AS table_name`
    );
    assert.equal(table.rows[0]?.table_name, 'paddle_fixed_term_entitlements');

    const checks = await client.query(
      `SELECT pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
       WHERE conrelid = 'paddle_fixed_term_entitlements'::regclass
         AND contype = 'c'`
    );
    assert.ok(checks.rows.some(row =>
      /starts_at/.test(row.definition) &&
      /created_at/.test(row.definition) &&
      /1 year/.test(row.definition)
    ), 'fixed-term expiry must be capped against both purchase time and server receipt time');

    const triggers = await client.query(
      `SELECT tgname, pg_get_triggerdef(oid) AS definition
       FROM pg_trigger
       WHERE tgrelid = 'paddle_fixed_term_entitlements'::regclass
         AND NOT tgisinternal`
    );
    const triggerNames = new Set(triggers.rows.map(row => row.tgname));
    assert.ok(triggerNames.has('paddle_fixed_term_entitlements_guard'));
    assert.ok(triggerNames.has('paddle_fixed_term_entitlements_no_truncate'));
    assert.ok(triggerNames.has('paddle_fixed_term_entitlements_owner_evidence_guard'));
    const ownerEvidence = triggers.rows.find(row =>
      row.tgname === 'paddle_fixed_term_entitlements_owner_evidence_guard'
    );
    assert.match(ownerEvidence.definition, /DEFERRABLE INITIALLY DEFERRED/);

    const privileges = await client.query(
      `SELECT
         has_table_privilege('vow_app_runtime', 'public.paddle_fixed_term_entitlements', 'SELECT') AS can_select,
         has_table_privilege('vow_app_runtime', 'public.paddle_fixed_term_entitlements', 'INSERT') AS can_insert,
         has_table_privilege('vow_app_runtime', 'public.paddle_fixed_term_entitlements', 'UPDATE') AS can_update,
         has_table_privilege('vow_app_runtime', 'public.paddle_fixed_term_entitlements', 'DELETE') AS can_delete,
         has_table_privilege('vow_app_runtime', 'public.paddle_fixed_term_entitlements', 'TRUNCATE') AS can_truncate,
         has_table_privilege('vow_app_runtime', 'public.paddle_fixed_term_entitlements', 'TRIGGER') AS can_create_trigger`
    );
    assert.deepEqual(privileges.rows[0], {
      can_select: true,
      can_insert: true,
      can_update: true,
      can_delete: false,
      can_truncate: false,
      can_create_trigger: false
    });

    const legacyReason = await client.query(
      `SELECT pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
       WHERE conrelid = 'paddle_lifetime_entitlements'::regclass
         AND contype = 'c'`
    );
    assert.ok(legacyReason.rows.some(row => row.definition.includes('max_duration_policy')),
      'legacy lifetime provenance must record its policy conversion reason');

    const legacyGuard = await client.query(
      `SELECT pg_get_functiondef(
         'require_paddle_lifetime_entitlement_owner_evidence()'::regprocedure
       ) AS definition`
    );
    assert.match(legacyGuard.rows[0].definition,
      /current_status = 'revoked' AND current_revoke_reason = 'max_duration_policy'/);
  } finally {
    client.release();
    await pool.end();
  }
});
