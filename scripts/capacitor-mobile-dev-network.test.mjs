import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureIosLocalNetworking } from './capacitor-mobile-dev-network.mjs';

test('adds only the iOS local-network ATS exception when explicitly enabled', () => {
  const input = '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.vow.app</string></dict></plist>';
  const result = ensureIosLocalNetworking(input, true);
  assert.match(result, /<key>NSAppTransportSecurity<\/key>/);
  assert.match(result, /<key>NSAllowsLocalNetworking<\/key>\s*<true\s*\/>/);
  assert.match(result, /<string>com\.vow\.app<\/string>/);
  assert.doesNotMatch(result, /NSAllowsArbitraryLoads/);
});

test('preserves existing ATS settings and is idempotent', () => {
  const input = '<plist><dict><key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/><key>NSExceptionDomains</key><dict/></dict></dict></plist>';
  assert.equal(ensureIosLocalNetworking(input, true), input);
});

test('does not weaken ATS when mobile development mode is disabled', () => {
  const input = '<plist><dict><key>CFBundleIdentifier</key><string>com.vow.app</string></dict></plist>';
  assert.equal(ensureIosLocalNetworking(input, false), input);
});

test('rejects malformed plist when a local exception is requested', () => {
  assert.throws(() => ensureIosLocalNetworking('<plist><dict>', true), /ios_info_plist_root_dictionary_missing/);
});
