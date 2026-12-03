import 'dotenv/config';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { verifyEncryptedBackupBundleDirectory } from './verify-encrypted-backups.js';

const { Pool } = pg;

export const OPS_HEALTH_DEFAULTS = Object.freeze({
  queueWarnPending: 100,
  queueWarnOldestMinutes: 60,
  queueCriticalOldestMinutes: 1440,
  backupWarnAgeHours: 26,
  backupCriticalAgeHours: 48
});

const QUEUE_SQL = [
  "SELECT 'private_photo' AS queue_name,",
  "       COUNT(created_at)::int AS pending,",
  "       COUNT(created_at) FILTER (WHERE next_attempt_at <= statement_timestamp())::int AS due,",
  "       COUNT(created_at) FILTER (WHERE attempts > 0)::int AS retrying,",
  "       0::int AS failed, MIN(created_at) AS oldest_created_at,",
  "       COALESCE(MAX(attempts), 0)::int AS max_attempts, 0::int AS acknowledged_awaiting_apply",
  "FROM private_photo_purge_queue",
  "UNION ALL",
  "SELECT 'private_voice_intro', COUNT(created_at)::int,",
  "       COUNT(created_at) FILTER (WHERE next_attempt_at <= statement_timestamp())::int,",
  "       COUNT(created_at) FILTER (WHERE attempts > 0)::int, 0::int,",
  "       MIN(created_at), COALESCE(MAX(attempts), 0)::int, 0::int",
  "FROM private_voice_intro_purge_queue",
  "UNION ALL",
  "SELECT 'identity_l3_media',",
  "       COUNT(created_at) FILTER (WHERE status IN ('queued', 'processing', 'failed'))::int,",
  "       COUNT(created_at) FILTER (WHERE status IN ('queued', 'processing') AND next_attempt_at <= statement_timestamp())::int,",
  "       COUNT(created_at) FILTER (WHERE attempts > 0 AND status IN ('queued', 'processing', 'failed'))::int,",
  "       COUNT(created_at) FILTER (WHERE status = 'failed')::int,",
  "       MIN(created_at) FILTER (WHERE status IN ('queued', 'processing', 'failed')),",
  "       COALESCE(MAX(attempts) FILTER (WHERE status IN ('queued', 'processing', 'failed')), 0)::int, 0::int",
  "FROM identity_l3_media_purge_jobs",
  "UNION ALL",
  "SELECT 'privacy_recovery_ledger_outbox',",
  "       COUNT(created_at) FILTER (WHERE status IN ('pending', 'processing'))::int,",
  "       COUNT(created_at) FILTER (WHERE (status = 'pending' AND next_attempt_at <= statement_timestamp()) OR (status = 'processing' AND lease_expires_at <= statement_timestamp()))::int,",
  "       COUNT(created_at) FILTER (WHERE attempts > 0 AND status IN ('pending', 'processing'))::int,",
  "       COUNT(created_at) FILTER (WHERE status = 'dead')::int,",
  "       MIN(created_at) FILTER (WHERE status IN ('pending', 'processing')),",
  "       COALESCE(MAX(attempts) FILTER (WHERE status IN ('pending', 'processing')), 0)::int, 0::int",
  "FROM privacy_recovery_ledger_outbox",
  "UNION ALL",
  "SELECT 'privacy_recovery_ledger_intents',",
  "       COUNT(created_at)::int, COUNT(created_at)::int, 0::int, 0::int,",
  "       MIN(created_at), 0::int, 0::int",
  "FROM privacy_recovery_ledger_intents",
  "UNION ALL",
  "SELECT 'privacy_recovery_ack_gated_operations',",
  "       COUNT(created_at) FILTER (WHERE status <> 'applied')::int,",
  "       COUNT(created_at) FILTER (WHERE status = 'pending')::int,",
  "       COUNT(created_at) FILTER (WHERE status = 'acknowledged')::int,",
  "       0::int,",
  "       MIN(CASE WHEN status = 'acknowledged' THEN acknowledged_at ELSE created_at END) FILTER (WHERE status <> 'applied'),",
  "       0::int,",
  "       COUNT(*) FILTER (WHERE status = 'acknowledged')::int",
  "FROM privacy_recovery_operations",
  "UNION ALL",
  "SELECT 'gift_address_draft_ttl',",
  "       COUNT(expires_at) FILTER (WHERE expires_at <= statement_timestamp())::int,",
  "       COUNT(expires_at) FILTER (WHERE expires_at <= statement_timestamp())::int,",
  "       0::int, 0::int,",
  "       MIN(expires_at) FILTER (WHERE expires_at <= statement_timestamp()), 0::int, 0::int",
  "FROM gift_address_drafts"
].join('\n');

function statusRank(status) {
  return status === 'critical' ? 2 : status === 'warning' ? 1 : 0;
}

function combineStatus(statuses) {
  return statuses.reduce((worst, current) =>
    statusRank(current) > statusRank(worst) ? current : worst, 'healthy');
}

export function evaluateQueueHealth(row, { now = new Date(), thresholds = OPS_HEALTH_DEFAULTS } = {}) {
  const pending = Number(row.pending || 0);
  const due = Number(row.due || 0);
  const retrying = Number(row.retrying || 0);
  const failed = Number(row.failed || 0);
  const acknowledgedAwaitingApply = Number(row.acknowledged_awaiting_apply || 0);
  const oldestCreatedAt = row.oldest_created_at ? new Date(row.oldest_created_at) : null;
  const oldestMinutes = oldestCreatedAt && Number.isFinite(oldestCreatedAt.getTime())
    ? Math.max(0, (now.getTime() - oldestCreatedAt.getTime()) / 60_000)
    : null;
  let status = 'healthy';
  const reasons = [];

  if (failed > 0) {
    status = 'critical';
    reasons.push('failed_jobs_present');
  }
  if (oldestMinutes !== null && oldestMinutes >= thresholds.queueCriticalOldestMinutes) {
    status = 'critical';
    reasons.push('oldest_job_exceeds_critical_age');
  } else if (oldestMinutes !== null && oldestMinutes >= thresholds.queueWarnOldestMinutes) {
    status = combineStatus([status, 'warning']);
    reasons.push('oldest_job_exceeds_warning_age');
  }
  if (pending > thresholds.queueWarnPending) {
    status = combineStatus([status, 'warning']);
    reasons.push('pending_count_exceeds_warning_threshold');
  }
  if (retrying > 0) {
    status = combineStatus([status, 'warning']);
    reasons.push('retry_attempts_present');
  }
  if (acknowledgedAwaitingApply > 0) {
    status = combineStatus([status, 'warning']);
    reasons.push('acknowledged_operations_awaiting_domain_apply');
  }

  return {
    queue: row.queue_name,
    status,
    pending,
    due,
    retrying,
    failed,
    acknowledgedAwaitingApply,
    oldestCreatedAt: oldestCreatedAt && Number.isFinite(oldestCreatedAt.getTime())
      ? oldestCreatedAt.toISOString() : null,
    oldestMinutes: oldestMinutes === null ? null : Math.round(oldestMinutes),
    maxAttempts: Number(row.max_attempts || 0),
    reasons
  };
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

export async function inspectBackupDirectory(directory, {
  archivePattern,
  now = new Date(),
  thresholds = OPS_HEALTH_DEFAULTS
} = {}) {
  if (!directory) return { status: 'not_configured', configured: false, latest: null, ageHours: null, reason: null };

  const resolvedDirectory = path.resolve(directory);
  let rootInfo;
  try {
    rootInfo = await lstat(resolvedDirectory);
  } catch (error) {
    return { status: 'critical', configured: true, latest: null, ageHours: null, reason: error?.code === 'ENOENT' ? 'backup_directory_missing' : 'backup_directory_unreadable' };
  }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    return { status: 'critical', configured: true, latest: null, ageHours: null, reason: 'backup_directory_not_a_real_directory' };
  }

  const names = await readdir(resolvedDirectory);
  const archives = [];
  for (const name of names) {
    if (!archivePattern.test(name)) continue;
    const filePath = path.join(resolvedDirectory, name);
    const info = await lstat(filePath);
    if (info.isSymbolicLink() || !info.isFile()) {
      return { status: 'critical', configured: true, latest: name, ageHours: null, reason: 'backup_archive_not_a_regular_file' };
    }
    archives.push({ name, filePath, mtimeMs: info.mtimeMs });
  }

  if (archives.length === 0) {
    return { status: 'critical', configured: true, latest: null, ageHours: null, reason: 'no_encrypted_backup_found' };
  }
  archives.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const latest = archives[0];
  const checksumPath = latest.filePath + '.sha256';
  let checksumInfo;
  try {
    checksumInfo = await lstat(checksumPath);
  } catch {
    return { status: 'critical', configured: true, latest: latest.name, ageHours: null, reason: 'latest_backup_checksum_missing' };
  }
  if (checksumInfo.isSymbolicLink() || !checksumInfo.isFile()) {
    return { status: 'critical', configured: true, latest: latest.name, ageHours: null, reason: 'latest_backup_checksum_not_a_regular_file' };
  }
  const checksumText = await readFile(checksumPath, 'utf8');
  const checksumMatch = checksumText.match(/^([a-f0-9]{64})\s+\*?([^\r\n]+)\s*$/i);
  if (!checksumMatch || checksumMatch[2] !== latest.name) {
    return { status: 'critical', configured: true, latest: latest.name, ageHours: null, reason: 'latest_backup_checksum_malformed_or_filename_mismatch' };
  }
  const actualDigest = await sha256File(latest.filePath);
  if (actualDigest.toLowerCase() !== checksumMatch[1].toLowerCase()) {
    return { status: 'critical', configured: true, latest: latest.name, ageHours: null, reason: 'latest_backup_checksum_mismatch' };
  }

  const ageHours = Math.max(0, (now.getTime() - latest.mtimeMs) / 3_600_000);
  let status = 'healthy';
  let reason = null;
  if (ageHours >= thresholds.backupCriticalAgeHours) {
    status = 'critical';
    reason = 'latest_backup_exceeds_critical_age';
  } else if (ageHours >= thresholds.backupWarnAgeHours) {
    status = 'warning';
    reason = 'latest_backup_exceeds_warning_age';
  }

  return {
    status,
    configured: true,
    latest: latest.name,
    ageHours: Math.round(ageHours * 10) / 10,
    checksum: 'verified',
    reason
  };
}

export async function inspectBackupBundleDirectory(directory, {
  manifestHmacSecret = process.env.BACKUP_MANIFEST_HMAC_SECRET,
  now = new Date(),
  thresholds = OPS_HEALTH_DEFAULTS
} = {}) {
  if (!directory) return { status: 'not_configured', configured: false, latest: null, ageHours: null, reason: null };
  let verification;
  try {
    verification = await verifyEncryptedBackupBundleDirectory(directory, {
      name: 'bundle',
      manifestHmacSecret,
      latestOnly: true
    });
  } catch (error) {
    return {
      status: 'critical',
      configured: true,
      latest: null,
      ageHours: null,
      reason: error?.code === 'EACCES' ? 'backup_bundle_directory_unreadable' : 'backup_bundle_verification_failed'
    };
  }
  if (verification.status !== 'verified' || !Number.isFinite(verification.latestMtimeMs)) {
    return {
      status: 'critical',
      configured: true,
      latest: verification.latest || null,
      ageHours: null,
      reason: verification.failures?.[0]?.includes(':')
        ? verification.failures[0].slice(verification.failures[0].indexOf(':') + 1)
        : verification.failures?.[0] || 'backup_bundle_verification_failed',
      checked: verification.checked || 0,
      bundlesChecked: verification.bundlesChecked || 0
    };
  }
  const ageHours = Math.max(0, (now.getTime() - verification.latestMtimeMs) / 3_600_000);
  let status = 'healthy';
  let reason = null;
  if (ageHours >= thresholds.backupCriticalAgeHours) {
    status = 'critical';
    reason = 'latest_backup_exceeds_critical_age';
  } else if (ageHours >= thresholds.backupWarnAgeHours) {
    status = 'warning';
    reason = 'latest_backup_exceeds_warning_age';
  }
  return {
    status,
    configured: true,
    latest: verification.latest,
    ageHours: Math.round(ageHours * 10) / 10,
    manifest: 'authenticated',
    artifactsChecked: verification.checked,
    bundlesChecked: verification.bundlesChecked,
    reason
  };
}

export async function collectOpsHealth({
  databaseUrl = process.env.DATABASE_URL,
  pool: suppliedPool,
  now = new Date(),
  thresholds = OPS_HEALTH_DEFAULTS,
  backupBundleDir = process.env.OPS_BACKUP_BUNDLE_DIR,
  backupManifestHmacSecret = process.env.BACKUP_MANIFEST_HMAC_SECRET,
  postgresBackupDir = process.env.OPS_POSTGRES_BACKUP_DIR,
  privatePhotoBackupDir = process.env.OPS_PRIVATE_PHOTO_BACKUP_DIR,
  privateVoiceBackupDir = process.env.OPS_PRIVATE_VOICE_BACKUP_DIR,
  identityL3BackupDir = process.env.OPS_PRIVATE_IDENTITY_L3_BACKUP_DIR,
  requireBackups = process.env.OPS_REQUIRE_BACKUPS !== 'false'
} = {}) {
  if (!databaseUrl && !suppliedPool) throw new Error('DATABASE_URL is required');
  const pool = suppliedPool || new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 5_000,
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
  });

  try {
    const [queueResult, bundleBackup, postgresBackup, privatePhotoBackup, privateVoiceBackup, identityL3Backup] = await Promise.all([
      pool.query(QUEUE_SQL),
      inspectBackupBundleDirectory(backupBundleDir, { manifestHmacSecret: backupManifestHmacSecret, now, thresholds }),
      inspectBackupDirectory(postgresBackupDir, { archivePattern: /^vow-postgres-.*\.dump\.age$/, now, thresholds }),
      inspectBackupDirectory(privatePhotoBackupDir, { archivePattern: /^vow-private-media-.*\.tar\.age$/, now, thresholds }),
      inspectBackupDirectory(privateVoiceBackupDir, { archivePattern: /^vow-private-media-.*\.tar\.age$/, now, thresholds }),
      inspectBackupDirectory(identityL3BackupDir, { archivePattern: /^vow-private-media-.*\.tar\.age$/, now, thresholds })
    ]);
    const queues = queueResult.rows.map(row => evaluateQueueHealth(row, { now, thresholds }));
    const backups = {
      bundle: bundleBackup,
      postgres: postgresBackup,
      privatePhoto: privatePhotoBackup,
      privateVoice: privateVoiceBackup,
      identityL3: identityL3Backup
    };
    const unconfiguredBackups = bundleBackup.status === 'not_configured' ? ['bundle'] : [];
    const configuredBackupStatuses = Object.values(backups)
      .filter(backup => backup.status !== 'not_configured')
      .map(backup => backup.status);
    const status = combineStatus([
      ...queues.map(queue => queue.status),
      ...configuredBackupStatuses,
      ...(requireBackups && unconfiguredBackups.length > 0 ? ['critical'] : [])
    ]);
    return {
      generatedAt: now.toISOString(),
      status,
      configurationIssues: requireBackups && unconfiguredBackups.length > 0
        ? ['backup_bundle_not_configured']
        : [],
      queues,
      backups
    };
  } finally {
    if (!suppliedPool) await pool.end();
  }
}

export async function sendHealthchecksSignal(report, {
  pingUrl = process.env.OPS_HEALTHCHECKS_PING_URL,
  fetchImpl = globalThis.fetch
} = {}) {
  if (!pingUrl) return { status: 'not_configured' };
  const parsed = new URL(pingUrl);
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'hc-ping.com' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    segments.length < 1 ||
    segments.length > 2 ||
    segments.some(segment => !/^[a-zA-Z0-9_-]+$/.test(segment)) ||
    ['start', 'fail', 'log'].includes(segments.at(-1))
  ) {
    throw new Error('OPS_HEALTHCHECKS_PING_URL must be a base HTTPS Healthchecks.io ping URL');
  }
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable for Healthchecks.io signaling');

  const signal = report?.status === 'healthy' ? 'success' : 'fail';
  const endpoint = parsed.origin + parsed.pathname.replace(/\/+$/, '') + (signal === 'fail' ? '/fail' : '');
  const safePayload = {
    status: report?.status || 'critical',
    generatedAt: report?.generatedAt || null,
    queues: (report?.queues || []).map(queue => ({
      queue: queue.queue,
      status: queue.status,
      pending: queue.pending,
      due: queue.due,
      retrying: queue.retrying,
      failed: queue.failed,
      acknowledgedAwaitingApply: queue.acknowledgedAwaitingApply,
      oldestMinutes: queue.oldestMinutes
    })),
    backups: Object.fromEntries(Object.entries(report?.backups || {}).map(([name, backup]) => [
      name,
      { status: backup.status, latest: backup.latest, ageHours: backup.ageHours, reason: backup.reason }
    ]))
  };
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(safePayload),
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error('Healthchecks.io rejected the operations signal');
  return { status: 'sent', signal };
}

export function opsHealthExitCode(report) {
  return report?.status === 'critical' ? 2 : report?.status === 'warning' ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  collectOpsHealth()
    .then(async report => {
      console.log(JSON.stringify(report, null, 2));
      try {
        await sendHealthchecksSignal(report);
      } catch (error) {
        console.error('Healthchecks.io operations signal failed:', error?.message || 'unknown error');
        process.exitCode = 2;
      }
      process.exitCode = Math.max(process.exitCode || 0, opsHealthExitCode(report));
    })
    .catch(error => {
      console.error('Vow operations health report failed:', error?.message || 'unknown error');
      process.exitCode = 2;
    });
}
