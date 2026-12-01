import test from 'node:test';
import assert from 'node:assert/strict';
import { assertPrivacyLedgerBackupReady } from './assert-privacy-ledger-backup-ready.mjs';

function fakePool(row) {
  const calls = [];
  return {
    calls,
    async query(sql) {
      calls.push(sql);
      return { rows: [row] };
    }
  };
}

test('backup boundary accepts only a fully drained Ledger and ACK-gated database state', async () => {
  const pool = fakePool({
    pending_intents: '0',
    undelivered_outbox: '0',
    unapplied_operations: '0',
    expired_gift_drafts: '0',
    provider_verification_documents: '0',
    max_acknowledged_sequence: '17'
  });
  assert.deepEqual(await assertPrivacyLedgerBackupReady(pool), {
    pendingIntents: 0,
    undeliveredOutbox: 0,
    unappliedOperations: 0,
    expiredGiftDrafts: 0,
    providerVerificationDocuments: 0,
    maxAcknowledgedSequence: 17
  });
  assert.equal(pool.calls.length, 1);
  assert.match(pool.calls[0], /privacy_recovery_ledger_intents/);
  assert.match(pool.calls[0], /privacy_recovery_ledger_outbox WHERE status <> 'acknowledged'/);
  assert.match(pool.calls[0], /privacy_recovery_operations WHERE status <> 'applied'/);
  assert.match(pool.calls[0], /MAX\(ledger_sequence\)/);
});

test('backup boundary refuses pending automatic intents, undelivered events, or unapplied ACK-gated operations', async () => {
  const pool = fakePool({
    pending_intents: '2',
    undelivered_outbox: '3',
    unapplied_operations: '1',
    expired_gift_drafts: '4',
    provider_verification_documents: '7',
    max_acknowledged_sequence: '17'
  });
  await assert.rejects(
    assertPrivacyLedgerBackupReady(pool),
    error => {
      assert.equal(error.message, 'privacy_ledger_backup_boundary_not_drained');
      assert.deepEqual(error.counts, {
        pendingIntents: 2,
        undeliveredOutbox: 3,
        unappliedOperations: 1,
        expiredGiftDrafts: 4,
    providerVerificationDocuments: 7,
        maxAcknowledgedSequence: 17
      });
      return true;
    }
  );
});

test('backup boundary refuses to snapshot expired temporary gift-address ciphertext', async () => {
  const pool = fakePool({
    pending_intents: '0',
    undelivered_outbox: '0',
    unapplied_operations: '0',
    expired_gift_drafts: '1',
    provider_verification_documents: '0',
    max_acknowledged_sequence: '17'
  });
  await assert.rejects(
    assertPrivacyLedgerBackupReady(pool),
    error => {
      assert.equal(error.message, 'privacy_ledger_backup_boundary_not_drained');
      assert.deepEqual(error.counts, {
        pendingIntents: 0,
        undeliveredOutbox: 0,
        unappliedOperations: 0,
        expiredGiftDrafts: 1,
    providerVerificationDocuments: 0,
        maxAcknowledgedSequence: 17
      });
      return true;
    }
  );
});

test('backup boundary fails closed on malformed database counts', async () => {
  await assert.rejects(
    assertPrivacyLedgerBackupReady(fakePool({
      pending_intents: 'not-a-count',
      undelivered_outbox: '0',
      unapplied_operations: '0',
      expired_gift_drafts: '0',
    provider_verification_documents: '0',
    max_acknowledged_sequence: '17'
    })),
    /privacy_ledger_backup_preflight_count_invalid/
  );
});

test('backup boundary fails closed on a malformed acknowledged Ledger watermark', async () => {
  await assert.rejects(
    assertPrivacyLedgerBackupReady(fakePool({
      pending_intents: '0',
      undelivered_outbox: '0',
      unapplied_operations: '0',
      expired_gift_drafts: '0',
    provider_verification_documents: '0',
      max_acknowledged_sequence: 'not-a-sequence'
    })),
    /privacy_ledger_backup_preflight_count_invalid/
  );
});

test('backup boundary fails closed when a required recovery table/query is unavailable', async () => {
  const pool = { async query() { throw new Error('relation_missing'); } };
  await assert.rejects(assertPrivacyLedgerBackupReady(pool), /relation_missing/);
});


test('backup boundary refuses bundles while provider verification documents lack a supported private-object backup lifecycle', async () => {
  const pool = fakePool({
    pending_intents: '0',
    undelivered_outbox: '0',
    unapplied_operations: '0',
    expired_gift_drafts: '0',
    provider_verification_documents: '2',
    max_acknowledged_sequence: '17'
  });
  await assert.rejects(assertPrivacyLedgerBackupReady(pool), error => {
    assert.equal(error.message, 'privacy_ledger_backup_boundary_not_drained');
    assert.equal(error.counts.providerVerificationDocuments, 2);
    return true;
  });
});
