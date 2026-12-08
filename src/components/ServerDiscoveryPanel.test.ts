import test from 'node:test';
import assert from 'node:assert/strict';
import { isCurrentDiscoverySearchResponse, isSafeProfilePhotoUrl, normalizeFemaleDailyQuota, isFemaleWeeklyMatchQuotaExhausted, millisecondsUntilNextUtcDay, normalizeCompatibilityExplanation, getDiscoveryErrorMessage } from './ServerDiscoveryPanel.tsx';

test('server profile photos must use private same-origin photo assets', () => {
  assert.equal(
    isSafeProfilePhotoUrl('/api/photos/123e4567-e89b-12d3-a456-426614174000'),
    true
  );
  for (const value of [
    'https://tracker.example/photo.jpg',
    'http://images.example/photo.jpg',
    '//tracker.example/photo.jpg',
    '/uploads/private/photo.jpg',
    '/api/photos/not-a-uuid',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    ' /api/photos/123e4567-e89b-12d3-a456-426614174000',
    '/api/photos/123e4567-e89b-12d3-a456-426614174000?track=1'
  ]) {
    assert.equal(isSafeProfilePhotoUrl(value), false, String(value));
  }
});

test('discovery ignores a response parsed after a newer search or account session starts', () => {
  assert.equal(isCurrentDiscoverySearchResponse(4, 4, 2, 2), true);
  assert.equal(isCurrentDiscoverySearchResponse(4, 5, 2, 2), false,
    'a newer filter/search request invalidates the earlier response');
  assert.equal(isCurrentDiscoverySearchResponse(4, 4, 2, 3), false,
    'a session switch invalidates a response even when its body resolves later');
  assert.equal(isCurrentDiscoverySearchResponse(0, 0, 2, 2), false);
  assert.equal(isCurrentDiscoverySearchResponse(4, 4, Number.NaN, 2), false);
});


test('female daily quota payloads are validated before being displayed', () => {
  assert.deepEqual(normalizeFemaleDailyQuota({ limit: 3, used: 2, remaining: 1, timezone: 'UTC' }), {
    limit: 3, used: 2, remaining: 1, timezone: 'UTC'
  });
  assert.equal(normalizeFemaleDailyQuota({ limit: 3, used: 3, remaining: 0, timezone: 'UTC' })?.remaining, 0);
  assert.equal(normalizeFemaleDailyQuota({ limit: 3, used: 3, remaining: 1, timezone: 'UTC' }), null);
  assert.equal(normalizeFemaleDailyQuota({ limit: 4, used: 1, remaining: 3, timezone: 'UTC' }), null);
  assert.equal(normalizeFemaleDailyQuota({ limit: 3, used: -1, remaining: 4, timezone: 'UTC' }), null);
  assert.equal(normalizeFemaleDailyQuota(null), null);
});

test('weekly match quota exhaustion is recognized only for an explicit exhausted quota response', () => {
  assert.equal(isFemaleWeeklyMatchQuotaExhausted({ type: 'weekly_matches', exhausted: true }), true);
  assert.equal(isFemaleWeeklyMatchQuotaExhausted({ type: 'weekly_matches', exhausted: false }), false);
  assert.equal(isFemaleWeeklyMatchQuotaExhausted({ type: 'daily_profiles', exhausted: true }), false);
  assert.equal(isFemaleWeeklyMatchQuotaExhausted(null), false);
});


test('stale daily profile actions refresh discovery and exhausted undo reports the quota', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /response\.status === 403 && data\?\.error === 'profile_not_issued_today'/);
  assert.equal((source.match(/await search\(\);\s*if \(actionEpoch === sessionEpoch\.current\) setNotice\(t\('profileNotIssuedToday'\)\);/g) || []).length, 2,
    'both stale likes and passes refresh discovery before showing the localized notice');
  assert.match(source, /response\.status === 429 && data\?\.error === 'daily_profile_limit_reached'/);
  assert.match(source, /setDailyQuota\(exhaustedQuota\)/);
  assert.match(source, /setNotice\(t\('femaleDailyQuotaExhausted'\)\)/);
});

test('undoing a like reissues the profile instead of restoring a cached card across UTC days', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  const undoStart = source.indexOf('const undoPass = async () => {');
  const reportStart = source.indexOf('const submitReport = async', undoStart);
  assert.ok(undoStart >= 0 && reportStart > undoStart, 'discovery undo handler exists');
  const undo = source.slice(undoStart, reportStart);
  const likeStart = undo.indexOf("if (lastAction?.type === 'like')");
  const likeEnd = undo.indexOf("const response = lastAction", likeStart);
  assert.ok(likeStart >= 0 && likeEnd > likeStart, 'undo-like branch exists');
  const unlike = undo.slice(likeStart, likeEnd);
  assert.ok(unlike.indexOf('await search();') > unlike.indexOf('setActionHistory('),
    'after removing the like, the card must be reissued by the server before it can be shown again');
  assert.doesNotMatch(unlike, /setProfiles\(current => current\.some\(item => item\.id === lastAction\.profile\.id\)/,
    'the old cached profile must not bypass the current UTC-day exposure reservation');
});

test('weekly match quota 429 responses are shown as quota notices, not generic send failures', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  const quotaCheck = source.indexOf('response.status === 429 && isFemaleWeeklyMatchQuotaExhausted(data?.quota)');
  const genericFailure = source.indexOf("if (!response.ok) throw new Error(t('sendLikeError'))");
  assert.ok(quotaCheck >= 0 && genericFailure > quotaCheck,
    'the explicit weekly quota response must be handled before the generic HTTP error');
});

test('failed discovery refresh clears the last server-confirmed daily quota', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  const catchStart = source.indexOf('} catch (error) {', source.indexOf('const search = useCallback'));
  const catchEnd = source.indexOf('\n    } finally {', catchStart);
  assert.ok(catchStart >= 0 && catchEnd > catchStart, 'discovery search failure handler exists');
  const failureHandler = source.slice(catchStart, catchEnd);
  assert.match(failureHandler, /setDailyQuota\(null\)/,
    'a failed refresh must not keep displaying yesterday or otherwise stale quota usage');
});


test('daily discovery quota refresh is scheduled at the next UTC midnight', () => {
  assert.equal(millisecondsUntilNextUtcDay(Date.parse('2026-11-06T23:59:30.000Z')), 30_000);
  assert.equal(millisecondsUntilNextUtcDay(Date.parse('2026-11-06T00:00:00.000Z')), 86_400_000);
  assert.equal(millisecondsUntilNextUtcDay(Date.parse('2026-11-06T12:00:00.000Z')), 43_200_000);
});


test('discovery refreshes quota after UTC midnight when the timer fires or the tab becomes visible', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /millisecondsUntilNextUtcDay\(\)/);
  assert.match(source, /refreshIfUtcDayChanged\(\);\s*scheduleUtcResetRefresh\(\);/);
  assert.match(source, /document\.addEventListener\('visibilitychange', onVisibilityChange\)/);
  assert.match(source, /document\.visibilityState === 'visible'/);
});


test('undo refreshes Discovery when the UTC day changes before the restored card can be issued', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /response\.status === 409 && data\?\.error === 'quota_policy_changed_retry'/);
  assert.match(source, /await search\(\);\s*if \(actionEpoch === sessionEpoch\.current\) setNotice\(t\('discoveryQuotaChanged'\)\)/);
});

test('like and pass refresh Discovery when the UTC day or entitlement changes before commit', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  const retryHandlers = source.match(/response\.status === 409 && data\?\.error === 'quota_policy_changed_retry'/g) || [];
  assert.equal(retryHandlers.length, 3,
    'like, pass, and undo must all refresh Discovery after a pre-commit quota policy change');
  assert.equal(
    (source.match(/setNotice\(t\('discoveryQuotaChanged'\)\)/g) || []).length,
    3,
    'all three actions must show the localized quota refresh notice'
  );
});

test('discovery compatibility payload is bounded and keeps non-negotiables private until mutual match', () => {
  const valid = {
    version: 2,
    score: 84,
    dealbreakersHiddenUntilMatch: true,
    dimensions: [
      { key: 'family', score: 75, aligned: ['household'], discussionPoints: ['children'] },
      { key: 'budget', score: 80, aligned: ['gifts'], discussionPoints: ['financialModel'] },
      { key: 'conflict', score: 100, aligned: ['fidelity'], discussionPoints: [] },
      { key: 'lifestyle', score: 50, aligned: [], discussionPoints: ['relocation'] }
    ]
  };
  assert.deepEqual(normalizeCompatibilityExplanation(valid), valid);
  assert.equal(normalizeCompatibilityExplanation({ ...valid, dealbreakersHiddenUntilMatch: false }), null);
  assert.equal(normalizeCompatibilityExplanation({ ...valid, score: 101 }), null);
  assert.equal(normalizeCompatibilityExplanation({
    ...valid,
    dimensions: valid.dimensions.map((dimension, index) =>
      index === 0 ? { ...dimension, discussionPoints: ['raw_answer_value'] } : dimension
    )
  }), null);
  assert.equal(normalizeCompatibilityExplanation({
    ...valid,
    dimensions: valid.dimensions.slice(0, 3)
  }), null);
  assert.equal(normalizeCompatibilityExplanation(null), null);
});

test('native API configuration and session transport errors never leak internal codes into Discovery', () => {
  const localized = 'Unable to connect to the server.';
  for (const code of [
    'mobile_api_base_url_not_configured',
    'mobile_api_base_url_invalid',
    'mobile_api_https_required',
    'session_refresh_unavailable'
  ]) {
    assert.equal(getDiscoveryErrorMessage(new Error(code), localized), localized);
  }
  for (const detail of [
    'custom discovery failure',
    'TypeError: Failed to fetch',
    'ECONNREFUSED 127.0.0.1:8080',
    'internal_database_connection_failed'
  ]) {
    assert.equal(getDiscoveryErrorMessage(new Error(detail), localized), localized);
  }
  assert.equal(getDiscoveryErrorMessage(null, localized), localized);
});



test('server discovery exposes a disabled-when-clean reset action for all filters', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /data-testid="server-discovery-reset-filters"/);
  assert.match(source, /setCountry\(''\)[\s\S]*setCity\(''\)[\s\S]*setMinAge\(18\)[\s\S]*setMaxAge\(99\)[\s\S]*setIntent\('all'\)[\s\S]*setFamilyFormat\('all'\)[\s\S]*setChildrenFilter\('all'\)[\s\S]*setMinFinancialAlignment\(0\)/);
  assert.match(source, /disabled=\{busy \|\| \(!country\.trim\(\)[\s\S]*minFinancialAlignment === 0\)\}/);
});

test('server discovery primary controls use the editorial bronze palette and accessible focus ring', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /data-testid="server-discovery-search"[\s\S]{0,500}from-\\[#B88A4B\\] via-\\[#D1AD75\\] to-\\[#8C653B\\]/);
  assert.doesNotMatch(source, /data-testid="server-discovery-search"[\s\S]{0,500}bg-emerald-700/);
  assert.match(source, /data-testid="server-discovery-swipe-mode"[\s\S]{0,500}border-amber-400\/45 bg-amber-500\/10 text-amber-100/);
  assert.match(source, /vow-screen mb-5 rounded-3xl border border-rose-500\/20/);
  assert.doesNotMatch(source, /focus-visible:outline-sky-400/);
});


test('voice intro playback aborts its private media request when the card unmounts', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  const playerStart = source.indexOf('const VoiceIntroPlayer');
  const playerEnd = source.indexOf('export const ServerDiscoveryPanel', playerStart);
  assert.ok(playerStart >= 0 && playerEnd > playerStart, 'voice intro player exists');
  const player = source.slice(playerStart, playerEnd);
  assert.match(player, /loadAbortController\.current\?\.abort\(\)/,
    'unmount must cancel an in-flight media request');
  assert.match(player, /signal: controller\.signal/,
    'the request must be connected to its abort controller');
  assert.match(player, /!controller\.signal\.aborted/,
    'an aborted request must not surface as a playback error');
  assert.match(player, /if \(loadAbortController\.current === controller\) loadAbortController\.current = null/,
    'only the request that owns the controller may clear it');
});


test('discovery and profile actions never render server-controlled error messages', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  assert.ok(!source.includes('setNotice(error instanceof Error ? error.message'), 'transport exceptions must not be rendered verbatim');
  assert.doesNotMatch(source, /throw new Error\(data\?\.message/);
  assert.match(source, /response\.status === 402\) throw new Error\(t\('trialEndedLike'\)\)/);
  assert.match(source, /response\.status === 402\) throw new Error\(t\('trialEndedPass'\)\)/);
  assert.match(source, /response\.status === 402\) throw new Error\(t\('premiumUndoRequired'\)\)/);
  assert.match(source, /setNotice\(t\('trialEndedSearch'\)\)/);
});


test('discovery action transport exceptions are mapped to localized notices', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  assert.ok(!source.includes('setNotice(error instanceof Error ? error.message'), 'transport exceptions must not be rendered verbatim');
  for (const key of [
    'sendLikeError',
    'passError',
    'undoActionError',
    'reportError',
    'blockOperationError',
    'blockedProfilesLoadError'
  ]) {
    assert.ok(source.includes(`setNotice(t('${key}')`), `${key} must be the localized notice`);
  }
});


test('voice intro playback never exposes raw transport or media errors', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  const playerStart = source.indexOf('const VoiceIntroPlayer');
  const playerEnd = source.indexOf('export const ServerDiscoveryPanel', playerStart);
  const player = source.slice(playerStart, playerEnd);
  assert.ok(playerStart >= 0 && playerEnd > playerStart, 'voice intro player exists');
  assert.ok(player.includes("setError(t('voiceIntroPlaybackError'))"));
  assert.ok(!player.includes('cause.message'), 'raw fetch and media errors must not reach the UI');
});


test('registered discovery quick-search fields are accessible, clearable and submit on Enter', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /id="server-search-country"/);
  assert.match(source, /id="server-search-city"/);
  assert.match(source, /htmlFor="server-search-country"/);
  assert.match(source, /htmlFor="server-search-city"/);
  assert.match(source, /aria-label="Clear country"/);
  assert.match(source, /aria-label="Clear city"/);
  assert.match(source, /event\.key === 'Enter' && !event\.nativeEvent\.isComposing && !busy/);
  assert.match(source, /autoComplete="country-name"/);
  assert.match(source, /autoComplete="address-level2"/);
  assert.match(source, /vow-discovery-search-input/);
  assert.equal((source.match(/data-testid="server-discovery-search"/g) || []).length, 1,
    'only one primary search action should be rendered');
});


test('editing location fields does not trigger a network search for every keystroke', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  const initialSearchEffect = source.slice(
    source.indexOf('// Load once on entry.'),
    source.indexOf('useEffect(() => {', source.indexOf('// Load once on entry.') + 1)
  );
  assert.match(initialSearchEffect, /void search\(\)/);
  assert.match(initialSearchEffect, /\}, \[\]\);/,
    'the initial fetch runs once; field edits wait for explicit submit');
  assert.match(source, /onKeyDown=\{event => \{ if \(event\.key === 'Enter' && !event\.nativeEvent\.isComposing && !busy\)/);
  assert.match(source, /onClick=\{\(\) => \{ setFiltersOpen\(false\); void search\(\); \}\}/);
});


test('discovery location inputs are bounded and use the restrained theme-aware search treatment', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./ServerDiscoveryPanel.tsx', import.meta.url), 'utf8');
  const styles = await readFile(new URL('../index.css', import.meta.url), 'utf8');
  const countryStart = source.indexOf('id="server-search-country"');
  const cityStart = source.indexOf('id="server-search-city"');
  assert.ok(countryStart >= 0 && cityStart > countryStart, 'both location inputs exist');
  const countryInput = source.slice(countryStart, source.indexOf('/>', countryStart));
  const cityInput = source.slice(cityStart, source.indexOf('/>', cityStart));
  for (const input of [countryInput, cityInput]) {
    assert.match(input, /maxLength=\{(?:100|120)\}/, 'location text is bounded before it reaches the URL');
    assert.match(input, /disabled=\{busy\}/, 'inputs stay locked while a request is in flight to prevent query/result mismatch');
    assert.match(input, /spellCheck=\{false\}/, 'browser autocorrection must not rewrite place names');
    assert.match(input, /vow-discovery-search-input/, 'both fields share the dedicated visual treatment');
    assert.match(input, /!event\.nativeEvent\.isComposing/, 'IME composition Enter must not submit an unfinished place name');
  }
  assert.match(styles, /\.vow-discovery-search-input[\s\S]*?border: 1px solid/);
  assert.match(styles, /\.vow-discovery-search-input:focus-visible[\s\S]*?outline: none !important/);
  assert.match(source, /id="server-search-country"[\s\S]*?maxLength=\{100\}/);
  assert.match(source, /id="server-search-city"[\s\S]*?maxLength=\{120\}/);
  assert.match(styles, /:root\[data-theme="light"\] \.vow-discovery-search-input/);
  assert.match(styles, /prefers-reduced-motion: reduce[\s\S]*?\.vow-discovery-search-input/);
});
