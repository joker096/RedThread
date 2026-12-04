import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isCurrentPaddleSessionAction } from './PaddleSubscriptionPanel.tsx';

test('Paddle actions are valid only for the authenticated session that started them', () => {
  assert.equal(isCurrentPaddleSessionAction(0, 0), true);
  assert.equal(isCurrentPaddleSessionAction(4, 4), true);
  assert.equal(isCurrentPaddleSessionAction(3, 4), false);
  assert.equal(isCurrentPaddleSessionAction(4, 5), false);
  assert.equal(isCurrentPaddleSessionAction(Number.NaN, 4), false);
  assert.equal(isCurrentPaddleSessionAction(4, Number.POSITIVE_INFINITY), false);
});

test('Premium UI offers only finite plans and labels the one-year purchase explicitly', async () => {
  const source = await readFile(new URL('./PaddleSubscriptionPanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /Premium на 12 месяцев/);
  assert.match(source, /без автопродления/);
  assert.match(source, /pendingCheckoutPlan === 'lifetime'/,
    'an unpaid legacy lifetime checkout cannot be resumed from the UI');
  assert.doesNotMatch(source, /без ограничения срока|пожизненный Premium/i);
});
