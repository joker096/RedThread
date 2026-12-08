import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAccountReuseDigest,
  createSessionToken,
  hashPassword,
  hashSessionToken,
  isAdultDate,
  isValidEmail,
  normalizeEmail,
  verifyPassword
} from './security.js';

test('password hashes verify only the original password', async () => {
  const encoded = await hashPassword('Correct Horse Battery Staple 42!');
  assert.match(encoded, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.equal(await verifyPassword('Correct Horse Battery Staple 42!', encoded), true);
  assert.equal(await verifyPassword('wrong password', encoded), false);
  assert.equal(await verifyPassword('anything', 'invalid-hash'), false);
});

test('email normalization and validation are deterministic', () => {
  assert.equal(normalizeEmail('  User@Example.COM '), 'user@example.com');
  assert.equal(isValidEmail('user@example.com'), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail('x'.repeat(250) + '@example.com'), false);
});

test('email validation rejects malformed dot placement and domain labels', () => {
  for (const email of [
    '.user@example.com',
    'user.@example.com',
    'user..name@example.com',
    'user@example..com',
    'user@-example.com',
    'user@example-.com',
    'user@example.c',
    'user@@example.com',
    'user name@example.com',
    'user@example.com.'
  ]) {
    assert.equal(isValidEmail(email), false, `should reject ${email}`);
  }
});

test('email validation accepts normal and Unicode dot-atom addresses', () => {
  for (const email of [
    'user@example.com',
    'first.last+tag@example.co.uk',
    'иван@example.გე',
    'user@sub-domain.example.com'
  ]) {
    assert.equal(isValidEmail(email), true, `should accept ${email}`);
  }
});

test('adult date validation rejects minors and invalid calendar dates', () => {
  const now = new Date('2026-10-16T12:00:00.000Z');
  assert.equal(isAdultDate('2008-10-16', now), true);
  assert.equal(isAdultDate('2008-10-17', now), false);
  assert.equal(isAdultDate('2010-01-01', now), false);
  assert.equal(isAdultDate('2008-02-30', now), false);
  assert.equal(isAdultDate('16-10-2000', now), false);
});

test('session tokens are opaque and stored hashes are not the raw token', () => {
  const token = createSessionToken();
  const digest = hashSessionToken(token);
  assert.equal(token.length >= 40, true);
  assert.equal(digest.length, 64);
  assert.notEqual(digest, token);
  assert.notEqual(hashSessionToken(createSessionToken()), digest);
});


test('account reuse digest is keyed, normalized, and fails closed without a strong stable key', () => {
  const key = 'a'.repeat(64);
  const digest = createAccountReuseDigest('  User@Example.COM ', key);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest, createAccountReuseDigest('user@example.com', key));
  assert.notEqual(digest, createAccountReuseDigest('user@example.com', 'b'.repeat(64)));
  assert.equal(createAccountReuseDigest('user@example.com', ''), null);
  assert.equal(createAccountReuseDigest('user@example.com', 'short'), null);
  assert.equal(createAccountReuseDigest('', key), null);
});


test('discovery search is session-protected, rate-limited, and bounds location filters server-side', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./index.js', import.meta.url), 'utf8');
  assert.match(source, /app\.get\('\/api\/profiles\/search', profileActionLimiter, requireSession,/);
  assert.match(source, /const country = cleanFilter\(req\.query\.country, 100\)/);
  assert.match(source, /const city = cleanFilter\(req\.query\.city, 120\)/);
  assert.match(source, /const profileActionLimiter = rateLimit\([\s\S]*?windowMs: 15 \* 60 \* 1000,[\s\S]*?limit: 60/);
  assert.match(source, /p\.country ILIKE '%' \|\| \$2 \|\| '%'/);
  assert.match(source, /p\.city ILIKE '%' \|\| \$3 \|\| '%'/);
  assert.match(source, /const \{ assessment_answers: candidateAnswers, my_assessment_answers: myAnswers, \.\.\.publicProfile \} = profile/);
});
