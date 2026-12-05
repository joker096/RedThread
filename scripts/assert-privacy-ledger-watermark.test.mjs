import test from 'node:test';
import assert from 'node:assert/strict';
import { assertPrivacyLedgerWatermarkCoversAcknowledgedSequence } from './assert-privacy-ledger-watermark.mjs';

test('backup accepts an export watermark covering the highest acknowledged PostgreSQL sequence', () => {
  assert.equal(assertPrivacyLedgerWatermarkCoversAcknowledgedSequence('18', '17'), true);
  assert.equal(assertPrivacyLedgerWatermarkCoversAcknowledgedSequence('17', '17'), true);
});

test('backup rejects a stale external export behind an acknowledged PostgreSQL event', () => {
  assert.throws(
    () => assertPrivacyLedgerWatermarkCoversAcknowledgedSequence('16', '17'),
    /privacy_ledger_export_behind_acknowledged_event/
  );
});

test('backup rejects malformed or non-decimal watermarks without numeric coercion', () => {
  for (const [exportWatermark, acknowledged] of [
    ['01', '1'], ['1.0', '1'], ['-1', '0'], ['not-a-sequence', '0'], ['1', '']
  ]) {
    assert.throws(
      () => assertPrivacyLedgerWatermarkCoversAcknowledgedSequence(exportWatermark, acknowledged),
      /privacy_ledger_watermark_value_invalid/
    );
  }
});
