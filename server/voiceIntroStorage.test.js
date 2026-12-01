import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, mkdtemp, mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  decryptVoiceIntro,
  encryptVoiceIntro,
  parseVoiceIntroEncryptionKey,
  parseVoiceIntroEncryptionKeyring,
  resolvePrivateVoiceIntroPath,
  ensurePrivateVoiceIntroStorageRoot,
  validateVoiceIntro,
  persistVoiceIntroReview,
  VOICE_INTRO_LIMITS
} from './voiceIntroStorage.js';

const key = Buffer.alloc(32, 7);
const regularFileStat = async () => ({ isFile: () => true, isSymbolicLink: () => false, nlink: 1 });

test('voice intro encryption uses authenticated encryption and rejects tampering', () => {
  const plain = Buffer.from('short private voice introduction');
  const encrypted = encryptVoiceIntro(plain, key);
  assert.notDeepEqual(encrypted, plain);
  assert.deepEqual(decryptVoiceIntro(encrypted, key), plain);
  const tampered = Buffer.from(encrypted);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptVoiceIntro(tampered, key), /voice_intro_authentication_failed/);
  assert.throws(() => decryptVoiceIntro(Buffer.from('not encrypted'), key), /invalid_voice_intro_ciphertext/);
});

test('voice intro key parser accepts only a 32-byte hexadecimal key', () => {
  assert.equal(parseVoiceIntroEncryptionKey('not-a-key'), null);
  assert.equal(parseVoiceIntroEncryptionKey('a'.repeat(64)).length, 32);
  assert.equal(parseVoiceIntroEncryptionKey('a'.repeat(63)), null);
});

test('voice intro storage paths are constrained to one UUID encrypted file under the private root', () => {
  const id = randomUUID();
  assert.equal(resolvePrivateVoiceIntroPath('/private/voice/' + id + '.enc', '/private/voice'), '/private/voice/' + id + '.enc');
  assert.throws(() => resolvePrivateVoiceIntroPath('/private/voice/../secret.enc', '/private/voice'), /outside the configured storage root/);
  assert.throws(() => resolvePrivateVoiceIntroPath('/private/voice/not-a-uuid.enc', '/private/voice'), /outside the configured storage root/);
});

test('voice intro validation enforces AAC, size and 15–25 second duration using parsed media metadata', async () => {
  const parser = async () => ({ format: { codec: 'AAC', duration: 20 } });
  const valid = await validateVoiceIntro(Buffer.alloc(100), 'audio/mp4; codecs=aac', parser);
  assert.deepEqual(valid, { mimeType: 'audio/mp4', durationMs: 20_000, byteSize: 100 });
  await assert.rejects(() => validateVoiceIntro(Buffer.alloc(100), 'audio/mpeg', parser), /unsupported_voice_intro_format/);
  await assert.rejects(() => validateVoiceIntro(Buffer.alloc(100), 'audio/mp4', async () => ({ format: { codec: 'AAC', duration: 14.9 } })), /voice_intro_duration_out_of_range/);
  await assert.rejects(() => validateVoiceIntro(Buffer.alloc(100), 'audio/mp4', async () => ({ format: { codec: 'AAC', duration: 25.1 } })), /voice_intro_duration_out_of_range/);
  await assert.rejects(() => validateVoiceIntro(Buffer.alloc(100), 'audio/mp4', async () => ({ format: { codec: 'MP3', duration: 20 } })), /invalid_voice_intro_metadata/);
  await assert.rejects(() => validateVoiceIntro(Buffer.alloc(VOICE_INTRO_LIMITS.maxBytes + 1), 'audio/mp4', parser), /voice_intro_too_large/);
});

test('rejecting a voice intro queues encrypted media for purge and writes an audit event', async () => {
  const statements = [];
  const storagePath = '/private/voice/' + randomUUID() + '.enc';
  const client = {
    query: async (sql, params) => {
      statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.includes('UPDATE profile_voice_intros')) {
        return { rows: [{ id: 'voice-1', userId: 'user-1', storagePath }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }
  };
  const result = await persistVoiceIntroReview(client, {
    voiceIntroId: 'voice-1', ownerId: 'user-1', moderatorId: 'moderator-1',
    status: 'rejected', reason: 'manual_review_rejected'
  });
  assert.deepEqual(result, { id: 'voice-1', userId: 'user-1', reviewStatus: 'rejected' });
  const purge = statements.find(item => item.sql.startsWith('INSERT INTO private_voice_intro_purge_queue'));
  assert.ok(purge);
  assert.deepEqual(purge.params, [[storagePath]]);
  assert.ok(statements.some(item => item.sql.startsWith('INSERT INTO moderation_audit_log')));
});

test('approving a voice intro preserves the encrypted media and writes an audit event', async () => {
  const statements = [];
  const client = {
    query: async (sql, params) => {
      statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.includes('UPDATE profile_voice_intros')) {
        return { rows: [{ id: 'voice-2', userId: 'user-2', storagePath: '/private/voice/' + randomUUID() + '.enc' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }
  };
  const result = await persistVoiceIntroReview(client, {
    voiceIntroId: 'voice-2', ownerId: 'user-2', moderatorId: 'moderator-2',
    status: 'approved'
  });
  assert.equal(result.reviewStatus, 'approved');
  assert.equal(statements.some(item => item.sql.startsWith('INSERT INTO private_voice_intro_purge_queue')), false);
  assert.ok(statements.some(item => item.sql.startsWith('INSERT INTO moderation_audit_log')));
});

test('voice intro review rejects invalid status before database writes', async () => {
  let writes = 0;
  await assert.rejects(() => persistVoiceIntroReview({ query: async () => { writes += 1; } }, {
    voiceIntroId: 'voice-3', ownerId: 'user-3', moderatorId: 'moderator-3', status: 'pending'
  }), /invalid_voice_intro_review_status/);
  assert.equal(writes, 0);
});


test('versioned voice envelope resolves key IDs and preserves legacy decryption', () => {
  const legacyKey = Buffer.alloc(32, 7);
  const activeKey = Buffer.alloc(32, 9);
  const keyring = { activeKeyId: 'key_2026_02', keys: new Map([['key_2026_02', activeKey], ['key_2026_01', legacyKey]]), legacyKey };
  const plain = Buffer.from('private recording bytes');
  const versioned = encryptVoiceIntro(plain, keyring);
  assert.ok(versioned.subarray(0, 9).equals(Buffer.from('VOWVOICE2')));
  assert.deepEqual(decryptVoiceIntro(versioned, keyring), plain);
  assert.throws(() => decryptVoiceIntro(versioned, { keys: new Map(), legacyKey }), /key_unavailable/);
  const legacy = encryptVoiceIntro(plain, legacyKey);
  assert.deepEqual(decryptVoiceIntro(legacy, keyring), plain);
  assert.throws(() => decryptVoiceIntro(legacy, { legacyKey: Buffer.alloc(32, 8) }), /authentication_failed/);
});

test('voice keyring parser validates key IDs, active key and key material', () => {
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  const parsed = parseVoiceIntroEncryptionKeyring({ keyringValue: JSON.stringify({ old_key: a, new_key: b }), activeKeyId: 'new_key', legacyKeyValue: a });
  assert.equal(parsed.activeKeyId, 'new_key');
  assert.equal(parsed.keys.get('old_key').length, 32);
  assert.equal(parsed.legacyKey.length, 32);
  assert.equal(parseVoiceIntroEncryptionKeyring({ keyringValue: '{bad', activeKeyId: 'new_key', legacyKeyValue: a }), null);
  assert.equal(parseVoiceIntroEncryptionKeyring({ keyringValue: JSON.stringify({ new_key: 'bad' }), activeKeyId: 'new_key', legacyKeyValue: a }), null);
  assert.equal(parseVoiceIntroEncryptionKeyring({ keyringValue: JSON.stringify({ old_key: a }), activeKeyId: 'missing', legacyKeyValue: a }), null);
});


test('private voice intro storage root rejects symlinked ancestors and creates nested roots safely', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'vow-voice-storage-root-'));
  const real = path.join(parent, 'real');
  const linked = path.join(parent, 'linked');
  try {
    await mkdir(real);
    await symlink(real, linked, 'dir');
    await assert.rejects(
      ensurePrivateVoiceIntroStorageRoot(path.join(linked, 'nested'), { create: true }),
      /not_private_directory/
    );
    const nested = path.join(real, 'private', 'voice');
    assert.equal(await ensurePrivateVoiceIntroStorageRoot(nested, { create: true }), nested);
    assert.equal(await ensurePrivateVoiceIntroStorageRoot(nested), nested);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});


test('voice intro purge destroys a pooled client when rollback also fails', async () => {
  const storageRoot = await mkdtemp(path.join(os.tmpdir(), 'vow-voice-purge-rollback-'));
  const storagePath = path.join(storageRoot, randomUUID() + '.enc');
  const task = { id: 'voice-purge-rollback-task', storage_path: storagePath, attempts: 0 };
  const rollbackFailure = new Error('rollback connection lost');
  let releasedWith;
  let unlinkCalls = 0;
  const client = {
    async query(sql) {
      if (sql.includes('SELECT id, storage_path, attempts')) return { rows: [task], rowCount: 1 };
      if (sql.startsWith('INSERT INTO privacy_recovery_replay_purge_completions')) {
        throw new Error('transaction write failed');
      }
      if (sql.startsWith('UPDATE private_voice_intro_purge_queue')) {
        throw new Error('transaction is aborted');
      }
      if (sql === 'ROLLBACK') throw rollbackFailure;
      return { rows: [], rowCount: 1 };
    },
    release(error) { releasedWith = error; }
  };
  const pool = {
    async query() { return { rows: [{ id: task.id }] }; },
    async connect() { return client; }
  };
  try {
    const { processPrivateVoiceIntroPurgeBatch } = await import('./voiceIntroStorage.js');
    const summary = await processPrivateVoiceIntroPurgeBatch(pool, {
      statFile: regularFileStat,
      storageRoot,
      unlinkFile: async () => { unlinkCalls += 1; }
    });
    assert.deepEqual(summary, { scanned: 1, deleted: 0, retried: 0, failures: 1 });
    assert.equal(unlinkCalls, 1);
    assert.equal(releasedWith, rollbackFailure,
      'a connection with an unknown transaction state must be destroyed, not pooled');
  } finally {
    await rm(storageRoot, { recursive: true, force: true });
  }
});

test('voice intro purge records immutable recovery completion before deleting its queue task', async () => {
  const storageRoot = await mkdtemp(path.join(os.tmpdir(), 'vow-voice-purge-'));
  const storagePath = path.join(storageRoot, randomUUID() + '.enc');
  const statements = [];
  const operationOrder = [];
  const task = { id: 'voice-purge-task', storage_path: storagePath, attempts: 0 };
  const client = {
    async query(sql, params) {
      statements.push({ sql: sql.replace(/\\s+/g, ' ').trim(), params });
      operationOrder.push('sql:' + sql.replace(/\\s+/g, ' ').trim().split(' ')[0]);
      if (sql.includes('SELECT id, storage_path, attempts')) return { rows: [task], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = {
    async query() { return { rows: [{ id: task.id }] }; },
    async connect() { return client; }
  };
  const removed = [];
  try {
    const { processPrivateVoiceIntroPurgeBatch } = await import('./voiceIntroStorage.js');
    const summary = await processPrivateVoiceIntroPurgeBatch(pool, {
      statFile: regularFileStat,
      syncDirectory: async () => { operationOrder.push('fsync'); },
      storageRoot,
      unlinkFile: async file => { operationOrder.push('unlink'); removed.push(file); }
    });
    assert.deepEqual(summary, { scanned: 1, deleted: 1, retried: 0, failures: 0 });
    assert.deepEqual(removed, [storagePath]);
    assert.ok(operationOrder.indexOf('fsync') > operationOrder.indexOf('unlink'));
    assert.ok(operationOrder.indexOf('fsync') < operationOrder.indexOf('sql:INSERT'));
    const completion = statements.findIndex(item => item.sql.startsWith('INSERT INTO privacy_recovery_replay_purge_completions'));
    const deletion = statements.findIndex(item => item.sql.startsWith('DELETE FROM private_voice_intro_purge_queue'));
    assert.ok(completion >= 0);
    assert.ok(deletion > completion);
  } finally {
    await rm(storageRoot, { recursive: true, force: true });
  }
});


test('voice intro purge destroys its client after an ambiguous COMMIT', async () => {
  const storageRoot = await mkdtemp(path.join(os.tmpdir(), 'vow-voice-purge-commit-'));
  const storagePath = path.join(storageRoot, randomUUID() + '.enc');
  const task = { id: 'voice-purge-commit-task', storage_path: storagePath, attempts: 0 };
  const commitFailure = new Error('voice_purge_commit_ack_lost');
  const calls = [];
  let releasedWith;
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql === 'COMMIT') throw commitFailure;
      if (sql.includes('SELECT id, storage_path, attempts')) return { rows: [task], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release(error) { releasedWith = error; }
  };
  const pool = {
    async query() { return { rows: [{ id: task.id }] }; },
    async connect() { return client; }
  };
  try {
    const { processPrivateVoiceIntroPurgeBatch } = await import('./voiceIntroStorage.js');
    const summary = await processPrivateVoiceIntroPurgeBatch(pool, {
      statFile: regularFileStat,
      storageRoot, unlinkFile: async () => {}
    });
    assert.deepEqual(summary, { scanned: 1, deleted: 0, retried: 0, failures: 1 });
    assert.equal(calls.includes('ROLLBACK'), false,
      'a successful ROLLBACK could be a no-op after COMMIT actually succeeded');
    assert.equal(releasedWith, commitFailure);
  } finally {
    await rm(storageRoot, { recursive: true, force: true });
  }
});


test('voice intro purge retains a hardlinked file and schedules retry instead of claiming deletion', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'vow-voice-hardlink-'));
  const storageRoot = path.join(parent, 'private');
  const storagePath = path.join(storageRoot, randomUUID() + '.enc');
  const aliasPath = path.join(parent, 'outside-alias');
  await mkdir(storageRoot);
  await writeFile(storagePath, 'encrypted private voice', { mode: 0o600 });
  await link(storagePath, aliasPath);
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(storagePath, old, old);
  const task = { id: 'hardlinked-voice', storage_path: storagePath, attempts: 0 };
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
    const { processPrivateVoiceIntroPurgeBatch } = await import('./voiceIntroStorage.js');
    const result = await processPrivateVoiceIntroPurgeBatch(pool, {
      storageRoot,
      unlinkFile: async () => { unlinkCalls += 1; }
    });
    assert.deepEqual(result, { scanned: 1, deleted: 0, retried: 1, failures: 1 });
    assert.equal(unlinkCalls, 0);
    assert.equal((await (await import('node:fs/promises')).lstat(storagePath)).nlink, 2);
    assert.equal(statements.some(sql => sql.startsWith('UPDATE private_voice_intro_purge_queue')), true);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});


test('production voice storage readiness requires a real mounted volume', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vow-voice-mount-'));
  try {
    await assert.rejects(
      ensurePrivateVoiceIntroStorageRoot(root, { requireMount: true }),
      /private_media_storage_mount_missing/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
