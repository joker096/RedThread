import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupPrivateMediaUploadAfterFailure } from './privateMediaUploadCleanup.js';

test('published media is retained when COMMIT outcome is unknown', async () => {
  let unlinkCalls = 0;
  const result = await cleanupPrivateMediaUploadAfterFailure({
    fileWriteCompleted: true,
    commitAttempted: true,
    filePath: '/private/media/object.enc',
    unlinkFile: async () => { unlinkCalls += 1; }
  });
  assert.equal(result, 'retained_commit_outcome_unknown');
  assert.equal(unlinkCalls, 0);
});

test('published media is removed when failure happens before COMMIT is attempted', async () => {
  const removed = [];
  const result = await cleanupPrivateMediaUploadAfterFailure({
    fileWriteCompleted: true,
    commitAttempted: false,
    filePath: '/private/media/object.enc',
    statFile: async () => ({ isFile: () => true, isSymbolicLink: () => false, nlink: 1 }),
    unlinkFile: async filePath => removed.push(filePath)
  });
  assert.equal(result, 'removed');
  assert.deepEqual(removed, ['/private/media/object.enc']);
});

test('cleanup tolerates an already absent file and reports other unlink failures', async () => {
  const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
  assert.equal(await cleanupPrivateMediaUploadAfterFailure({
    fileWriteCompleted: true, commitAttempted: false, filePath: '/private/media/missing',
    statFile: async () => ({ isFile: () => true, isSymbolicLink: () => false, nlink: 1 }),
    unlinkFile: async () => { throw missing; }
  }), 'already_absent');
  assert.equal(await cleanupPrivateMediaUploadAfterFailure({
    fileWriteCompleted: true, commitAttempted: false, filePath: '/private/media/blocked',
    statFile: async () => ({ isFile: () => true, isSymbolicLink: () => false, nlink: 1 }),
    unlinkFile: async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); }
  }), 'cleanup_failed');
});

test('cleanup never unlinks an existing target when exclusive publication did not complete', async () => {
  let unlinkCalls = 0;
  const result = await cleanupPrivateMediaUploadAfterFailure({
    fileWriteCompleted: false,
    commitAttempted: false,
    filePath: '/private/media/pre-existing-object.enc',
    unlinkFile: async () => { unlinkCalls += 1; }
  });
  assert.equal(result, 'not_written');
  assert.equal(unlinkCalls, 0);
});

test('cleanup does nothing when no file was published', async () => {
  let unlinkCalls = 0;
  assert.equal(await cleanupPrivateMediaUploadAfterFailure({
    fileWriteCompleted: false,
    commitAttempted: false,
    filePath: '/private/media/object.enc',
    unlinkFile: async () => { unlinkCalls += 1; }
  }), 'not_written');
  assert.equal(unlinkCalls, 0);
});


test('cleanup refuses to unlink a hardlinked private-media upload artifact', async () => {
  let unlinkCalls = 0;
  const result = await cleanupPrivateMediaUploadAfterFailure({
    fileWriteCompleted: true,
    commitAttempted: false,
    filePath: '/private/media/hardlinked-object.enc',
    statFile: async () => ({ isFile: () => true, isSymbolicLink: () => false, nlink: 2 }),
    unlinkFile: async () => { unlinkCalls += 1; }
  });
  assert.equal(result, 'cleanup_failed');
  assert.equal(unlinkCalls, 0);
});
