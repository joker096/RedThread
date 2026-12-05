import { lstat } from 'node:fs/promises';

/**
 * A file published before a PostgreSQL transaction is committed must not be
 * unlinked after COMMIT has been sent: a lost acknowledgement cannot distinguish
 * an aborted transaction from a successful commit whose response was lost.
 */
export async function cleanupPrivateMediaUploadAfterFailure({
  fileWriteCompleted,
  commitAttempted,
  filePath,
  unlinkFile,
  statFile = lstat
} = {}) {
  if (fileWriteCompleted !== true) return 'not_written';
  if (commitAttempted === true) return 'retained_commit_outcome_unknown';
  if (typeof filePath !== 'string' || !filePath || typeof unlinkFile !== 'function') {
    throw new TypeError('private_media_upload_cleanup_input_invalid');
  }
  try {
    const stat = await statFile(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return 'cleanup_failed';
    await unlinkFile(filePath);
    return 'removed';
  } catch (error) {
    if (error?.code === 'ENOENT') return 'already_absent';
    return 'cleanup_failed';
  }
}
