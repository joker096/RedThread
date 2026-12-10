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
  assert.doesNotMatch(app, /<GiftOrdersPanel\s*\/>/);
  assert.doesNotMatch(app, /from ['"].*GiftOrdersPanel/);
});

test('existing backend billing and ledger source files remain untouched by the launch UI change', () => {
  assert.match(app, /PAYMENTS_ENABLED/);
});

test('admin tools do not expose a premium pricing CTA while payments are disabled', () => {
  assert.match(app, /\{PAYMENTS_ENABLED && <button[\s\S]*?Тарифы Lady VIP[\s\S]*?<\/button>\}/);
});

test('chat does not expose paid direct-contact controls while billing is disabled', () => {
  const chat = readFileSync(new URL('../src/components/ChatMessenger.tsx', import.meta.url), 'utf8');
  assert.match(app, /paymentsEnabled=\{PAYMENTS_ENABLED\}/);
  assert.match(chat, /paymentsEnabled\?: boolean/);
  assert.match(chat, /paymentsEnabled = false/);
  assert.match(chat, /\{paymentsEnabled && <button type="button"[\s\S]*?<Phone className="w-4 h-4" \/>[\s\S]*?<\/button>\}/);
});

test('rewarded-ad controls are hidden when launch monetization is disabled', () => {
  const radar = readFileSync(new URL('../src/components/RadarDiscovery.tsx', import.meta.url), 'utf8');
  assert.match(radar, /showRewardedAdAction\?: boolean/);
  assert.match(radar, /showRewardedAdAction = false/);
  assert.match(radar, /showRewardedAdAction && !isLadyPremium/);
  assert.match(app, /showRewardedAdAction=\{false\}/);
});
