import 'dotenv/config';
import pg from 'pg';

const { Pool } = pg;
const USAGE = 'Usage: node server/requeue-privacy-recovery.js <outbox|l3> <target-uuid> <ticket-ref> "<reason>" --confirm';

function parseArgs(args) {
  if (args.length !== 5 || !['outbox', 'l3'].includes(args[0]) || args[4] !== '--confirm' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(args[1]) ||
      !/^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$/.test(args[2]) ||
      args[3].trim().length < 12 || args[3].trim().length > 500) {
    throw new Error(USAGE);
  }
  return { target: args[0], id: args[1], ticket: args[2], reason: args[3].trim() };
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL must authenticate as a dedicated non-owner operator login');
  process.exit(1);
}

let input;
try {
  input = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5000,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
});

try {
  const client = await pool.connect();
  try {
    await client.query('SET ROLE vow_privacy_recovery_operator');
    const functionName = input.target === 'outbox'
      ? 'public.requeue_privacy_recovery_ledger_outbox'
      : 'public.requeue_identity_l3_media_purge_job';
    const result = await client.query(
      `SELECT ${functionName}($1::uuid, $2::text, $3::text) AS target_id`,
      [input.id, input.ticket, input.reason]
    );
    console.log(JSON.stringify({
      target: input.target,
      targetId: result.rows[0].target_id,
      state: input.target === 'outbox' ? 'pending' : 'queued',
      ticketRef: input.ticket,
      actor: (await client.query('SELECT session_user')).rows[0].session_user
    }));
  } finally {
    client.release();
  }
} catch (error) {
  console.error('Privacy recovery requeue rejected:', error?.message || 'unknown error');
  process.exitCode = 1;
} finally {
  await pool.end();
}
