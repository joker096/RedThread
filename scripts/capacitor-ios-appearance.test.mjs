import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const config = readFileSync(new URL('../capacitor.config.ts', import.meta.url), 'utf8');

test('configures the native iOS WKWebView background to the Vow dark canvas', () => {
  assert.match(config, /ios:\s*\{[\s\S]*?backgroundColor:\s*['"]#0B0C10['"]/);
});

test('keeps safe-area and system inset handling under Capacitor control', () => {
  assert.doesNotMatch(config, /contentInset:\s*['"](?:always|automatic|scrollableAxes)['"]/);
  assert.doesNotMatch(config, /insetsHandling:\s*['"]disable['"]/);
});
