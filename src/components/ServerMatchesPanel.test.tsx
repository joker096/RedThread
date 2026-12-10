import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deduplicateById,
  normalizeServerMatch,
  normalizeServerMessage,
  normalizeUserId,
  resolvePendingMessageId
} from './ServerMatchesPanel.tsx';

test('normalizes bounded match fields and safely handles optional location/message values', () => {
  assert.deepEqual(normalizeServerMatch({
    id: ' match-1 ', partnerId: ' user-2 ', displayName: ' Alex ', age: 32.9,
    country: ' Country '.repeat(20), city: ' City ', lastMessage: ' Hello ',
    lastMessageAt: '2026-10-22T12:00:00Z'
  }), {
    id: 'match-1', partnerId: 'user-2', displayName: 'Alex', age: 32,
    country: ' Country '.repeat(20).trim().slice(0, 100), city: 'City',
    lastMessage: 'Hello', lastMessageAt: '2026-10-22T12:00:00Z', chatExpiresAt: null, chatExpired: false
  });
  assert.deepEqual(normalizeServerMatch({
    id: 'match-2', partnerId: 'user-3', displayName: 'Sam', age: 18,
    country: null, city: 42, lastMessage: {}, lastMessageAt: 'not-a-date'
  }), {
    id: 'match-2', partnerId: 'user-3', displayName: 'Sam', age: 18,
    country: '', city: '', lastMessage: null, lastMessageAt: null, chatExpiresAt: null, chatExpired: false
  });
});


test('normalizes the server-authoritative chat expiry fields', () => {
  const expiresAt = '2026-11-12T12:00:00.000Z';
  const match = normalizeServerMatch({ id: 'm', partnerId: 'p', displayName: 'Alex', age: 30, chatExpiresAt: expiresAt, chatExpired: true });
  assert.equal(match?.chatExpiresAt, expiresAt);
  assert.equal(match?.chatExpired, true);
  assert.equal(normalizeServerMatch({ id: 'm', partnerId: 'p', displayName: 'Alex', age: 30, chatExpiresAt: 'invalid', chatExpired: 'true' })?.chatExpiresAt, null);
  assert.equal(normalizeServerMatch({ id: 'm', partnerId: 'p', displayName: 'Alex', age: 30, chatExpired: 'true' })?.chatExpired, false);
});

test('rejects malformed matches and invalid age or oversized required fields', () => {
  assert.equal(normalizeServerMatch(null), null);
  assert.equal(normalizeServerMatch([]), null);
  const base = { id: '1', partnerId: '2', displayName: 'Alex', age: 30 };
  for (const age of [17, 121, Number.NaN, Number.POSITIVE_INFINITY, '30']) {
    assert.equal(normalizeServerMatch({ ...base, age }), null);
  }
  assert.equal(normalizeServerMatch({ ...base, id: ' '.repeat(257) }), null);
  assert.equal(normalizeServerMatch({ ...base, partnerId: 'p'.repeat(257) }), null);
  assert.equal(normalizeServerMatch({ ...base, displayName: 'x'.repeat(101) }), null);
});

test('bounds optional match location and last-message fields', () => {
  const match = normalizeServerMatch({
    id: 'match-1', partnerId: 'user-1', displayName: 'Alex', age: 25,
    country: 'C'.repeat(150), city: 'T'.repeat(150),
    lastMessage: 'x'.repeat(1200), lastMessageAt: '2026-10-22T12:00:00Z'.padEnd(101, ' ')
  });
  assert.equal(match?.country.length, 100);
  assert.equal(match?.city.length, 100);
  assert.equal(match?.lastMessage?.length, 1000);
  assert.equal(match?.lastMessageAt, null);
});

test('normalizes message payloads and rejects malformed messages', () => {
  assert.deepEqual(normalizeServerMessage({
    id: ' msg-1 ', senderId: ' user-1 ', text: ' hello ', createdAt: '2026-10-22T12:00:00Z'
  }), {
    id: 'msg-1', senderId: 'user-1', text: ' hello ', createdAt: '2026-10-22T12:00:00Z'
  });
  assert.equal(normalizeServerMessage(null), null);
  assert.equal(normalizeServerMessage([]), null);
  assert.equal(normalizeServerMessage({ id: '1', senderId: '2', text: '  ', createdAt: '2026-10-22T12:00:00Z' }), null);
  assert.equal(normalizeServerMessage({ id: '1', senderId: '2', text: 'x'.repeat(10001), createdAt: '2026-10-22T12:00:00Z' }), null);
  assert.equal(normalizeServerMessage({ id: '1', senderId: '2', text: 'hello', createdAt: 'bad-date' }), null);
});

test('enforces message identifier and timestamp length limits', () => {
  const base = { id: 'm'.repeat(256), senderId: 'u'.repeat(256), text: 'hello', createdAt: '2026-10-22T12:00:00Z' };
  assert.equal(normalizeServerMessage(base)?.id, 'm'.repeat(256));
  assert.equal(normalizeServerMessage(base)?.senderId, 'u'.repeat(256));
  assert.equal(normalizeServerMessage({ ...base, id: 'm'.repeat(257) }), null);
  assert.equal(normalizeServerMessage({ ...base, senderId: 'u'.repeat(257) }), null);
  assert.equal(normalizeServerMessage({ ...base, createdAt: '2026-10-22T12:00:00Z'.padEnd(101, ' ') }), null);
});

test('normalizes user identifiers and preserves only the first item per id', () => {
  assert.equal(normalizeUserId(' user-1 '), 'user-1');
  assert.equal(normalizeUserId('   '), null);
  assert.equal(normalizeUserId('x'.repeat(257)), null);
  assert.equal(normalizeUserId(1), null);
  assert.deepEqual(deduplicateById([{ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'a', value: 3 }]), [
    { id: 'a', value: 1 }, { id: 'b', value: 2 }
  ]);
});

test('rejects empty and whitespace-only message timestamps', () => {
  const valid = {
    id: 'message-1',
    senderId: 'user-1',
    text: 'Hello',
    createdAt: '2026-10-22T12:00:00Z'
  };
  for (const createdAt of ['', '   ', '\t\n']) {
    assert.equal(normalizeServerMessage({ ...valid, createdAt }), null, 'message timestamp must not be blank');
  }
});

test('treats empty and whitespace-only match message timestamps as absent', () => {
  const valid = {
    id: 'match-1',
    partnerId: 'user-2',
    displayName: 'Alex',
    age: 30,
    lastMessageAt: '2026-10-22T12:00:00Z'
  };
  for (const lastMessageAt of ['', '   ', '\t\n']) {
    assert.equal(normalizeServerMatch({ ...valid, lastMessageAt })?.lastMessageAt, null);
  }
});

test('preserves the server precision cursor separately from the display timestamp', () => {
  const message = normalizeServerMessage({
    id: 'message-precision', senderId: 'user-1', text: 'Hello',
    createdAt: '2026-11-05T08:00:00.000Z',
    cursorCreatedAt: '2026-11-05T08:00:00.000123Z'
  });
  assert.equal(message?.createdAt, '2026-11-05T08:00:00.000Z');
  assert.equal(message?.cursorCreatedAt, '2026-11-05T08:00:00.000123Z');
});


test('reuses the same client message id for an ambiguous retry', () => {
  const first = resolvePendingMessageId(null, 'match-1', 'Hello', () => 'request-1');
  let generated = 0;
  const retry = resolvePendingMessageId(first, 'match-1', 'Hello', () => {
    generated += 1;
    return 'request-2';
  });
  assert.equal(retry.id, 'request-1');
  assert.equal(generated, 0);
});

test('creates a fresh client message id when the match or draft changes', () => {
  const first = resolvePendingMessageId(null, 'match-1', 'Hello', () => 'request-1');
  const changedText = resolvePendingMessageId(first, 'match-1', 'Hello again', () => 'request-2');
  const changedMatch = resolvePendingMessageId(changedText, 'match-2', 'Hello again', () => 'request-3');
  assert.equal(changedText.id, 'request-2');
  assert.equal(changedMatch.id, 'request-3');
});
