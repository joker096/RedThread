import { pathToFileURL } from 'node:url';

export function assertPrivacyLedgerWatermarkCoversAcknowledgedSequence(exportWatermark, maxAcknowledgedSequence) {
  const valid = value => typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value);
  if (!valid(exportWatermark) || !valid(maxAcknowledgedSequence)) {
    throw new Error('privacy_ledger_watermark_value_invalid');
  }
  if (BigInt(exportWatermark) < BigInt(maxAcknowledgedSequence)) {
    throw new Error('privacy_ledger_export_behind_acknowledged_event');
  }
  return true;
}

function main() {
  try {
    assertPrivacyLedgerWatermarkCoversAcknowledgedSequence(process.argv[2], process.argv[3]);
  } catch (error) {
    process.stderr.write((error?.message || 'privacy_ledger_watermark_check_failed') + '\n');
    process.exitCode = 78;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
