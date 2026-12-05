import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { link, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { privatePhotoPurgeExitCode } from './process-private-photo-purge.js';
import {
  normalizePrivatePhotoPurgeBatchSize,
  resolvePrivatePhotoPath,
  privatePhotoPurgeRetryDelayMs,
  queuePrivatePhotoPurges
} from './photoPurge.js';

const root = path.resolve('/srv/vow/private-photos');
const validPath = path.join(root, '123e4567-e89b-42d3-a456-426614174000.jpg');
const regularFileStat = async () => ({ isFile: () => true, isSymbolicLink: () => false, nlink: 1 });

test('private photo purge batch size is bounded', () => {
  assert.equal(normalizePrivatePhotoPurgeBatchSize('25'), 25);
  for (const value of [0, -1, 1001, 'nope', 1.5]) {
    assert.throws(() => normalizePrivatePhotoPurgeBatchSize(value), RangeError);
  }
});

test('private photo path accepts only generated files directly under storage root', () => {
  assert.equal(resolvePrivatePhotoPath(validPath, root), validPath);
  for (const value of [
    '/etc/passwd',
    path.join(root, '..', 'secret.jpg'),
    path.join(root, 'nested', '123e4567-e89b-42d3-a456-426614174000.jpg'),
    path.join(root, 'not-a-uuid.jpg'),
    path.join(root, '123e4567-e89b-42d3-a456-426614174000.gif')
  ]) {
    assert.throws(() => resolvePrivatePhotoPath(value, root), error => error.code === 'PHOTO_PATH_INVALID');
  }
  assert.throws(() => resolvePrivatePhotoPath(validPath, ''), TypeError);
});

test('private photo purge retries use capped exponential backoff', () => {
  assert.equal(privatePhotoPurgeRetryDelayMs(0), 60_000);
  assert.equal(privatePhotoPurgeRetryDelayMs(1), 120_000);
  assert.equal(privatePhotoPurgeRetryDelayMs(9), 6 * 60 * 60 * 1000);
  assert.equal(privatePhotoPurgeRetryDelayMs(20), 6 * 60 * 60 * 1000);
  assert.throws(() => privatePhotoPurgeRetryDelayMs(-1), RangeError);
});

test('queueing deduplicates paths and safely handles an empty list', async () => {
  const calls = [];
  const client = { query: async (...args) => { calls.push(args); return { rowCount: 2 }; } };
  assert.equal(await queuePrivatePhotoPurges(client, []), 0);
  assert.equal(calls.length, 0);
  assert.equal(await queuePrivatePhotoPurges(client, [validPath, validPath, null]), 2);
  assert.deepEqual(calls[0][1], [[validPath]]);
});

test('purge worker deletes a file and its queue row transactionally', async () => {
  const statements = [];
  const operationOrder = [];
  const task = { id: 'task-1', storage_path: validPath, attempts: 0 };
  const client = {
    query: async (sql, params) => {
      statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      operationOrder.push('sql:' + sql.replace(/\s+/g, ' ').trim().split(' ')[0]);
      if (sql.includes('SELECT id, storage_path, attempts')) return { rows: [task], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release: () => {}
  };
  const pool = {
    query: async () => ({ rows: [{ id: task.id }] }),
    connect: async () => client
  };
  const removed = [];
  const { processPrivatePhotoPurgeBatch } = await import('./photoPurge.js');
  const summary = await processPrivatePhotoPurgeBatch(pool, {
    syncDirectory: async () => { operationOrder.push('fsync'); },
    statFile: regularFileStat,
    storageRoot: root,
    unlinkFile: async file => { operationOrder.push('unlink'); removed.push(file); }
  });
  assert.deepEqual(summary, { scanned: 1, deleted: 1, retried: 0, failures: 0 });
  assert.deepEqual(removed, [validPath]);
  assert.ok(operationOrder.indexOf('fsync') > operationOrder.indexOf('unlink'));
  assert.ok(operationOrder.indexOf('fsync') < operationOrder.indexOf('sql:INSERT'));
  const completionIndex = statements.findIndex(item => item.sql.startsWith('INSERT INTO privacy_recovery_replay_purge_completions'));
  const deleteIndex = statements.findIndex(item => item.sql.startsWith('DELETE FROM private_photo_purge_queue'));
  assert.ok(completionIndex >= 0, 'successful unlink must create an immutable recovery completion when an obligation exists');
  assert.ok(deleteIndex > completionIndex, 'completion must be recorded before the transient queue row is removed');
  assert.equal(statements.at(-1).sql, 'COMMIT');
});

test('purge worker retains failed tasks and schedules a retry', async () => {
  const statements = [];
  const task = { id: 'task-2', storage_path: validPath, attempts: 2 };
  const client = {
    query: async (sql, params) => {
      statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.includes('SELECT id, storage_path, attempts')) return { rows: [task], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release: () => {}
  };
  const pool = {
    query: async () => ({ rows: [{ id: task.id }] }),
    connect: async () => client
  };
  const { processPrivatePhotoPurgeBatch } = await import('./photoPurge.js');
  const summary = await processPrivatePhotoPurgeBatch(pool, {
    syncDirectory: async () => {},
    statFile: regularFileStat,
    storageRoot: root,
    unlinkFile: async () => { const error = new Error('permission denied'); error.code = 'EACCES'; throw error; }
  });
  assert.deepEqual(summary, { scanned: 1, deleted: 0, retried: 1, failures: 1 });
  const retry = statements.find(item => item.sql.startsWith('UPDATE private_photo_purge_queue'));
  assert.ok(retry);
  assert.equal(retry.params[1], 3);
  assert.equal(retry.params[3], 'EACCES');
  assert.equal(statements.at(-1).sql, 'COMMIT');
});


test('photo purge runner rejects a symlinked storage root and accepts a real directory', async () => {
  const { runPrivatePhotoPurge } = await import('./process-private-photo-purge.js');
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'vow-photo-purge-'));
  const realRoot = path.join(tempRoot, 'real');
  const linkedRoot = path.join(tempRoot, 'linked');
  const pool = { query: async () => ({ rows: [] }) };
  try {
    await (await import('node:fs/promises')).mkdir(realRoot);
    await symlink(realRoot, linkedRoot, 'dir');
    await assert.rejects(
      runPrivatePhotoPurge({ storageRoot: linkedRoot, pool }),
      /private_media_storage_root_unsafe/
    );
    const summary = await runPrivatePhotoPurge({ storageRoot: realRoot, pool });
    assert.deepEqual(summary, { scanned: 0, deleted: 0, retried: 0, failures: 0 });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});


test('photo purge process exit code reports deletion failures to the scheduler', () => {
  assert.equal(privatePhotoPurgeExitCode({ failures: 0 }), 0);
  assert.equal(privatePhotoPurgeExitCode({ failures: 1 }), 2);
  assert.equal(privatePhotoPurgeExitCode({ failures: 4 }), 2);
  assert.equal(privatePhotoPurgeExitCode(undefined), 0);
});


test('photo purge skips a queue row already locked by another worker', async () => {
  const statements = [];
  const client = {
    async query(sql) {
      statements.push(sql.replace(/\\s+/g, ' ').trim());
      if (sql.includes('FOR UPDATE SKIP LOCKED')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  const pool = {
    async query() { return { rows: [{ id: 'claimed-by-other-worker' }] }; },
    async connect() { return client; }
  };
  let unlinkCalls = 0;
  const { processPrivatePhotoPurgeBatch } = await import('./photoPurge.js');
  const summary = await processPrivatePhotoPurgeBatch(pool, {
    syncDirectory: async () => {},
    statFile: regularFileStat,
    storageRoot: root,
    unlinkFile: async () => { unlinkCalls += 1; }
  });
  assert.deepEqual(summary, { scanned: 1, deleted: 0, retried: 0, failures: 0 });
  assert.equal(unlinkCalls, 0);
  assert.ok(statements.includes('COMMIT'));
  assert.equal(statements.some(sql => sql.startsWith('DELETE FROM private_photo_purge_queue')), false);
});

test('photo purge safely resumes when the worker loses its commit after unlink', async () => {
  let queueExists = true;
  let commitCount = 0;
  let unlinkCount = 0;
  let completionExists = false;
  const { processPrivatePhotoPurgeBatch } = await import('./photoPurge.js');
  const pool = {
    async query() { return { rows: queueExists ? [{ id: 'crash-retry' }] : [] }; },
    async connect() {
      let connectionLost = false;
      let pendingDelete = false;
      let pendingCompletion = false;
      return {
        async query(sql) {
          if (connectionLost) throw new Error('connection_lost');
          if (sql.includes('SELECT id, storage_path, attempts')) {
            return { rows: queueExists ? [{ id: 'crash-retry', storage_path: validPath, attempts: 0 }] : [] };
          }
          if (sql.startsWith('INSERT INTO privacy_recovery_replay_purge_completions')) {
            pendingCompletion = true;
            return { rows: [], rowCount: 1 };
          }
          if (sql.startsWith('DELETE FROM private_photo_purge_queue')) {
            pendingDelete = true;
            return { rows: [], rowCount: 1 };
          }
          if (sql === 'COMMIT') {
            commitCount += 1;
            if (commitCount === 1) {
              connectionLost = true;
              throw new Error('simulated_connection_loss_before_commit');
            }
            if (pendingDelete) queueExists = false;
            if (pendingCompletion) completionExists = true;
            return { rows: [] };
          }
          if (sql === 'ROLLBACK') throw new Error('connection_lost');
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
  const first = await processPrivatePhotoPurgeBatch(pool, {
    syncDirectory: async () => {},
    statFile: regularFileStat,
    storageRoot: root,
    unlinkFile: async () => { unlinkCount += 1; }
  });
  assert.deepEqual(first, { scanned: 1, deleted: 0, retried: 0, failures: 1 });
  assert.equal(queueExists, true, 'failed transaction must leave the purge obligation queued');
  assert.equal(unlinkCount, 1);

  const second = await processPrivatePhotoPurgeBatch(pool, {
    syncDirectory: async () => {},
    statFile: regularFileStat,
    storageRoot: root,
    unlinkFile: async () => {
      const error = new Error('file was already removed by the previous worker');
      error.code = 'ENOENT';
      throw error;
    }
  });
  assert.deepEqual(second, { scanned: 1, deleted: 1, retried: 0, failures: 0 });
  assert.equal(queueExists, false);
  assert.equal(completionExists, true, 'retry after ENOENT must durably record the purge completion');
  assert.equal(unlinkCount, 1);
});


test('photo purge destroys its client when BEGIN acknowledgement is lost', async () => {
  const calls = [];
  const beginFailure = new Error('begin acknowledgement lost');
  let releasedWith;
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql === 'BEGIN') throw beginFailure;
      return { rows: [], rowCount: 0 };
    },
    release(error) { releasedWith = error; }
  };
  const pool = {
    async query() { return { rows: [{ id: 'begin-lost' }] }; },
    async connect() { return client; }
  };
  const { processPrivatePhotoPurgeBatch } = await import('./photoPurge.js');
  const result = await processPrivatePhotoPurgeBatch(pool, {
    syncDirectory: async () => {},
    statFile: regularFileStat,
    storageRoot: root, unlinkFile: async () => assert.fail('must not unlink')
  });
  assert.deepEqual(result, { scanned: 1, deleted: 0, retried: 0, failures: 1 });
  assert.deepEqual(calls, ['BEGIN']);
  assert.equal(releasedWith, beginFailure);
});

test('photo purge destroys its client after an ambiguous COMMIT without retry writes or rollback', async () => {
  const calls = [];
  const commitFailure = new Error('commit acknowledgement lost');
  let releasedWith;
  let unlinkCalls = 0;
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes('SELECT id, storage_path, attempts')) {
        return { rows: [{ id: 'commit-lost', storage_path: validPath, attempts: 0 }], rowCount: 1 };
      }
      if (sql === 'COMMIT') throw commitFailure;
      return { rows: [], rowCount: 1 };
    },
    release(error) { releasedWith = error; }
  };
  const pool = {
    async query() { return { rows: [{ id: 'commit-lost' }] }; },
    async connect() { return client; }
  };
  const { processPrivatePhotoPurgeBatch } = await import('./photoPurge.js');
  const result = await processPrivatePhotoPurgeBatch(pool, {
    syncDirectory: async () => {},
    statFile: regularFileStat,
    storageRoot: root,
    unlinkFile: async () => { unlinkCalls += 1; }
  });
  assert.deepEqual(result, { scanned: 1, deleted: 0, retried: 0, failures: 1 });
  assert.equal(unlinkCalls, 1);
  assert.equal(calls.at(-1), 'COMMIT');
  assert.equal(calls.includes('ROLLBACK'), false);
  assert.equal(calls.some(sql => sql.startsWith('UPDATE private_photo_purge_queue')), false);
  assert.equal(releasedWith, commitFailure);
});


test('photo purge retains a hardlinked file and schedules retry instead of claiming deletion', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'vow-photo-hardlink-'));
  const storageRoot = path.join(parent, 'private');
  const storagePath = path.join(storageRoot, '123e4567-e89b-42d3-a456-426614174090.jpg');
  const aliasPath = path.join(parent, 'outside-alias');
  await mkdir(storageRoot);
  await writeFile(storagePath, 'private photo', { mode: 0o600 });
  await link(storagePath, aliasPath);
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(storagePath, old, old);
  const task = { id: 'hardlinked-photo', storage_path: storagePath, attempts: 0 };
  const statements = [];
  let unlinkCalls = 0;
  const client = {
    async query(sql) {
      statements.push(String(sql));
      if (String(sql).includes('SELECT id, storage_path, attempts')) return { rows: [task], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = {
    async query() { return { rows: [{ id: task.id }] }; },
    async connect() { return client; }
  };
  try {
    const { processPrivatePhotoPurgeBatch } = await import('./photoPurge.js');
    const result = await processPrivatePhotoPurgeBatch(pool, {
    syncDirectory: async () => {},
      storageRoot,
      unlinkFile: async () => { unlinkCalls += 1; }
    });
    assert.deepEqual(result, { scanned: 1, deleted: 0, retried: 1, failures: 1 });
    assert.equal(unlinkCalls, 0);
    assert.equal((await (await import('node:fs/promises')).lstat(storagePath)).nlink, 2);
    assert.equal(statements.some(sql => sql.startsWith('UPDATE private_photo_purge_queue')), true);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
