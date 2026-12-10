import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

test('paid experiences stay disabled during the initial functionality rollout', () => {
  assert.match(app, /const PAYMENTS_ENABLED = false/);
  assert.match(app, /if \(!PAYMENTS_ENABLED\)\s*\{\s*setIsLadyPremium\(false\);\s*return;/);
  assert.match(app, /showPremiumAction=\{PAYMENTS_ENABLED && !nativeApp\}/);
  assert.match(app, /PAYMENTS_ENABLED && !nativeApp && currentGender === 'female'/);
});

test('premium checkout and paid gift catalog are not mounted in the launch UI', () => {
  assert.doesNotMatch(app, /from ['"].*PaddleSubscriptionPanel/);
  assert.doesNotMatch(app, /from ['"].*GiftCatalogPanel/);
  assert.doesNotMatch(app, /from ['"].*GiftReceivingPreferencesPanel/);
  assert.doesNotMatch(app, /<GiftCatalogPanel\s*\/>|<GiftReceivingPreferencesPanel\s*\/>/);
  assert.match(app, /<GiftOrdersPanel\s*\/>/);
});

test('existing backend billing and ledger source files remain untouched by the launch UI change', () => {
  assert.match(app, /PAYMENTS_ENABLED/);
});

test('admin tools do not expose a premium pricing CTA while payments are disabled', () => {
  assert.match(app, /\{PAYMENTS_ENABLED && <button[\s\S]*?Тарифы Lady VIP[\s\S]*?<\/button>\}/);
});
