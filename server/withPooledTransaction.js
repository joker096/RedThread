/**
 * Run work in a transaction on a pooled PostgreSQL client.
 *
 * A client whose transaction cannot be rolled back must be destroyed rather
 * than returned to the pool in an unknown protocol/transaction state.
 */
/**
 * Best-effort rollback for a manually managed transaction in an error path.
 *
 * Even when ROLLBACK responds successfully, callers cannot use this helper to
 * prove that a preceding COMMIT did not already succeed. Error-path clients are
 * therefore always destroyed instead of being returned to the pool. This is
 * deliberately conservative for failures that happened before COMMIT too.
 */
export async function rollbackPooledTransaction(client) {
  // The helper is called from catch paths where the failure may have happened
  // during BEGIN, COMMIT, or ROLLBACK. Sending another SQL command cannot prove
  // transaction outcome and may reuse an unsynchronized protocol connection.
  // Closing the client lets PostgreSQL abort any still-open transaction.
  client.release(new Error('discard pooled client after transaction failure'));
  return false;
}

export async function withPooledTransaction(pool, callback) {
  const client = await pool.connect();
  let transactionOpen = false;
  let commitAttempted = false;
  let releaseError;

  try {
    try {
      await client.query('BEGIN');
      transactionOpen = true;
    } catch (error) {
      // BEGIN may have failed after the connection lost synchronization.
      releaseError = error;
      throw error;
    }

    const result = await callback(client);
    // Once COMMIT has been sent, its outcome can be unknown if the response is
    // lost. A subsequent ROLLBACK may succeed as a no-op after a committed
    // transaction, so it cannot prove that the original transaction aborted.
    commitAttempted = true;
    await client.query('COMMIT');
    transactionOpen = false;
    return result;
  } catch (error) {
    if (commitAttempted) {
      // node-postgres destroys a client released with an error. Never return a
      // connection whose COMMIT outcome could not be established to the pool.
      releaseError = error;
      transactionOpen = false;
    } else if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
        transactionOpen = false;
      } catch (rollbackError) {
        // Never hand a connection with an open/unknown transaction to another request.
        releaseError = rollbackError;
      }
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}
