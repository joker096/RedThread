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


const styles = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

test('keeps the sticky app header below the iOS status bar and Dynamic Island', () => {
  assert.match(styles, /\.vow-app-header\s*\{[\s\S]*?padding-top:\s*max\(\.5rem,\s*env\(safe-area-inset-top\)\)/);
});
