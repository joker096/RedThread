/**
 * A file published before a PostgreSQL transaction is committed must not be
 * unlinked after COMMIT has been sent: a lost acknowledgement cannot distinguish
 * an aborted transaction from a successful commit whose response was lost.
 */
export async function cleanupPrivateMediaUploadAfterFailure({
  fileWriteAttempted,
  commitAttempted,
  filePath,
  unlinkFile
} = {}) {
  if (fileWriteAttempted !== true) return 'not_written';
  if (commitAttempted === true) return 'retained_commit_outcome_unknown';
  if (typeof filePath !== 'string' || !filePath || typeof unlinkFile !== 'function') {
    throw new TypeError('private_media_upload_cleanup_input_invalid');
  }
  try {
    await unlinkFile(filePath);
    return 'removed';
  } catch (error) {
    if (error?.code === 'ENOENT') return 'already_absent';
    return 'cleanup_failed';
  }
}
