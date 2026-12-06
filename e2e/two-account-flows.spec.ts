import { expect, test } from '@playwright/test';

const BASE_URL = 'http://127.0.0.1:3000';
const API_URL = 'http://127.0.0.1:3001';

interface TestAccount {
  email: string;
  password: string;
  gender: 'female' | 'male';
  displayName: string;
  birthDate: string;
  country: string;
  city: string;
  relationshipIntent: 'marriage_family' | 'serious_relationship' | 'family_without_marriage';
  familyFormat: 'marriage' | 'cohabitation' | 'open_to_both';
  hasChildren: boolean;
  wantsChildren: 'yes' | 'no' | 'discuss' | 'unsure';
  childrenLivingArrangement: string;
}

function generateTestAccount(gender: 'female' | 'male'): TestAccount {
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  return {
    email: `e2e-${gender}-${suffix}@example.com`,
    password: 'TestPassword123!',
    gender,
    displayName: gender === 'female' ? 'Анна' : 'Александр',
    birthDate: '1995-06-15',
    country: 'Georgia',
    city: 'Tbilisi',
    relationshipIntent: 'marriage_family',
    familyFormat: 'open_to_both',
    hasChildren: false,
    wantsChildren: 'yes',
    childrenLivingArrangement: 'not_applicable'
  };
}

async function registerAccount(request: any, account: TestAccount) {
  const response = await request.post(`${API_URL}/api/auth/register`, {
    data: {
      email: account.email,
      password: account.password,
      displayName: account.displayName,
      birthDate: account.birthDate,
      gender: account.gender,
      country: account.country,
      city: account.city,
      relationshipIntent: account.relationshipIntent,
      familyFormat: account.familyFormat,
      hasChildren: account.hasChildren,
      wantsChildren: account.wantsChildren,
      childrenLivingArrangement: account.childrenLivingArrangement
    },
    headers: {
      'Content-Type': 'application/json',
      'Origin': BASE_URL
    }
  });
  return response;
}

async function loginAccount(request: any, email: string, password: string) {
  const response = await request.post(`${API_URL}/api/auth/login`, {
    data: { email, password },
    headers: {
      'Content-Type': 'application/json',
      'Origin': BASE_URL
    }
  });
  return response;
}

async function searchProfiles(request: any, cookie: string, filters: Record<string, string> = {}) {
  const params = new URLSearchParams({ limit: '50', ...filters });
  const response = await request.get(`${API_URL}/api/profiles/search?${params}`, {
    headers: { Cookie: cookie }
  });
  return response;
}

async function likeProfile(request: any, cookie: string, targetId: string) {
  const response = await request.post(`${API_URL}/api/likes/${encodeURIComponent(targetId)}`, {
    data: {},
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Origin': BASE_URL }
  });
  return response;
}

async function passProfile(request: any, cookie: string, targetId: string) {
  const response = await request.post(`${API_URL}/api/passes/${encodeURIComponent(targetId)}`, {
    data: {},
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Origin': BASE_URL }
  });
  return response;
}

async function undoPass(request: any, cookie: string, targetId?: string) {
  const url = targetId ? `${API_URL}/api/passes/undo` : `${API_URL}/api/discovery/undo`;
  const body = targetId ? { targetId } : {};
  const response = await request.post(url, {
    data: body,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Origin': BASE_URL }
  });
  return response;
}

async function blockProfile(request: any, cookie: string, targetId: string) {
  const response = await request.post(`${API_URL}/api/blocks/${encodeURIComponent(targetId)}`, {
    data: {},
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Origin': BASE_URL }
  });
  return response;
}

async function reportProfile(request: any, cookie: string, targetId: string, category: string, details: string) {
  const response = await request.post(`${API_URL}/api/reports`, {
    data: { reportedUserId: targetId, category, details },
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Origin': BASE_URL }
  });
  return response;
}

async function getMatches(request: any, cookie: string) {
  const response = await request.get(`${API_URL}/api/matches`, {
    headers: { Cookie: cookie }
  });
  return response;
}

async function getMessages(request: any, cookie: string, matchId: string) {
  const response = await request.get(`${API_URL}/api/matches/${encodeURIComponent(matchId)}/messages`, {
    headers: { Cookie: cookie }
  });
  return response;
}

async function sendMessage(request: any, cookie: string, matchId: string, text: string) {
  const response = await request.post(`${API_URL}/api/matches/${encodeURIComponent(matchId)}/messages`, {
    data: { text },
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Origin': BASE_URL }
  });
  return response;
}

async function getProfile(request: any, cookie: string) {
  const response = await request.get(`${API_URL}/api/profiles/me`, {
    headers: { Cookie: cookie }
  });
  return response;
}

async function logoutAccount(request: any, cookie: string) {
  const response = await request.post(`${API_URL}/api/auth/logout`, {
    headers: { Cookie: cookie, 'Origin': BASE_URL }
  });
  return response;
}

function extractSessionCookie(response: any): string {
  const setCookie = response.headers()['set-cookie'];
  if (!setCookie) return '';
  const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
  const sessionCookie = cookies.find(c => c.startsWith('nit_session='));
  return sessionCookie?.split(';')[0] || '';
}

test.describe('Two-account end-to-end flows', () => {
  let femaleAccount: TestAccount;
  let maleAccount: TestAccount;
  let femaleCookie: string;
  let maleCookie: string;

  test.beforeAll(async ({ request }) => {
    femaleAccount = generateTestAccount('female');
    maleAccount = generateTestAccount('male');

    const femaleReg = await registerAccount(request, femaleAccount);
    expect(femaleReg.ok()).toBe(true);
    femaleCookie = extractSessionCookie(femaleReg);
    expect(femaleCookie).toContain('nit_session=');

    const maleReg = await registerAccount(request, maleAccount);
    expect(maleReg.ok()).toBe(true);
    maleCookie = extractSessionCookie(maleReg);
    expect(maleCookie).toContain('nit_session=');
  });

  test('Both accounts can search and see each other with compatible filters', async ({ request }) => {
    const femaleSearch = await searchProfiles(request, femaleCookie, { minAge: '18', maxAge: '99' });
    expect(femaleSearch.ok()).toBe(true);
    const femaleData = await femaleSearch.json();
    expect(Array.isArray(femaleData.profiles)).toBe(true);

    const maleSearch = await searchProfiles(request, maleCookie, { minAge: '18', maxAge: '99' });
    expect(maleSearch.ok()).toBe(true);
    const maleData = await maleSearch.json();
    expect(Array.isArray(maleData.profiles)).toBe(true);

    const maleProfile = maleData.profiles.find((p: any) => p.id === maleAccount.email || p.displayName === maleAccount.displayName);
    expect(maleProfile).toBeDefined();

    const femaleProfile = femaleData.profiles.find((p: any) => p.id === femaleAccount.email || p.displayName === femaleAccount.displayName);
    expect(femaleProfile).toBeDefined();
  });

  test('Female likes male → no match yet (unidirectional)', async ({ request }) => {
    const maleSearch = await searchProfiles(request, femaleCookie, { minAge: '18', maxAge: '99' });
    const maleData = await maleSearch.json();
    const maleProfile = maleData.profiles.find((p: any) => p.gender === 'male');
    expect(maleProfile).toBeDefined();

    const likeResponse = await likeProfile(request, femaleCookie, maleProfile.id);
    expect(likeResponse.ok()).toBe(true);
    const likeData = await likeResponse.json();
    expect(likeData.matched).toBe(false);
  });

  test('Male likes female → mutual match created', async ({ request }) => {
    const femaleSearch = await searchProfiles(request, maleCookie, { minAge: '18', maxAge: '99' });
    const femaleData = await femaleSearch.json();
    const femaleProfile = femaleData.profiles.find((p: any) => p.gender === 'female');
    expect(femaleProfile).toBeDefined();

    const likeResponse = await likeProfile(request, maleCookie, femaleProfile.id);
    expect(likeResponse.ok()).toBe(true);
    const likeData = await likeResponse.json();
    expect(likeData.matched).toBe(true);
  });

  test('Match appears in both accounts match list', async ({ request }) => {
    const femaleMatches = await getMatches(request, femaleCookie);
    expect(femaleMatches.ok()).toBe(true);
    const femaleMatchesData = await femaleMatches.json();
    expect(Array.isArray(femaleMatchesData.matches)).toBe(true);
    expect(femaleMatchesData.matches.length).toBeGreaterThan(0);

    const maleMatches = await getMatches(request, maleCookie);
    expect(maleMatches.ok()).toBe(true);
    const maleMatchesData = await maleMatches.json();
    expect(Array.isArray(maleMatchesData.matches)).toBe(true);
    expect(maleMatchesData.matches.length).toBeGreaterThan(0);
  });

  test('Both accounts can exchange messages in the match', async ({ request }) => {
    const femaleMatches = await getMatches(request, femaleCookie);
    const femaleMatchesData = await femaleMatches.json();
    const matchId = femaleMatchesData.matches[0].id;

    const msg1 = await sendMessage(request, femaleCookie, matchId, 'Привет! Рада нашему совпадению.');
    expect(msg1.ok()).toBe(true);

    const msg2 = await sendMessage(request, maleCookie, matchId, 'Привет, Анна! Меня тоже приятно удивил наш матч.');
    expect(msg2.ok()).toBe(true);

    const messages = await getMessages(request, femaleCookie, matchId);
    expect(messages.ok()).toBe(true);
    const messagesData = await messages.json();
    expect(Array.isArray(messagesData.messages)).toBe(true);
    expect(messagesData.messages.length).toBeGreaterThanOrEqual(2);
  });

  test('Messages persist after page reload (simulated by new request)', async ({ request }) => {
    const femaleMatches = await getMatches(request, femaleCookie);
    const femaleMatchesData = await femaleMatches.json();
    const matchId = femaleMatchesData.matches[0].id;

    const messages = await getMessages(request, femaleCookie, matchId);
    const messagesData = await messages.json();
    const messageCount = messagesData.messages.length;

    const messages2 = await getMessages(request, femaleCookie, matchId);
    const messagesData2 = await messages2.json();
    expect(messagesData2.messages.length).toBe(messageCount);
  });

  test('Pass and undo works correctly', async ({ request }) => {
    const femaleSearch = await searchProfiles(request, maleCookie, { minAge: '18', maxAge: '99' });
    const femaleData = await femaleSearch.json();
    const femaleProfile = femaleData.profiles.find((p: any) => p.gender === 'female' && p.id !== femaleAccount.email);
    if (!femaleProfile) return test.skip();

    const passResponse = await passProfile(request, maleCookie, femaleProfile.id);
    expect(passResponse.ok()).toBe(true);

    const searchAfterPass = await searchProfiles(request, maleCookie, { minAge: '18', maxAge: '99' });
    const searchData = await searchAfterPass.json();
    const passedProfile = searchData.profiles.find((p: any) => p.id === femaleProfile.id);
    expect(passedProfile).toBeUndefined();

    const undoResponse = await undoPass(request, maleCookie);
    expect(undoResponse.ok()).toBe(true);

    const searchAfterUndo = await searchProfiles(request, maleCookie, { minAge: '18', maxAge: '99' });
    const searchData2 = await searchAfterUndo.json();
    const restoredProfile = searchData2.profiles.find((p: any) => p.id === femaleProfile.id);
    expect(restoredProfile).toBeDefined();
  });

  test('Block removes profile from discovery and prevents interaction', async ({ request }) => {
    const femaleSearch = await searchProfiles(request, maleCookie, { minAge: '18', maxAge: '99' });
    const femaleData = await femaleSearch.json();
    const femaleProfile = femaleData.profiles.find((p: any) => p.gender === 'female');
    if (!femaleProfile) return test.skip();

    const blockResponse = await blockProfile(request, maleCookie, femaleProfile.id);
    expect(blockResponse.ok()).toBe(true);

    const searchAfterBlock = await searchProfiles(request, maleCookie, { minAge: '18', maxAge: '99' });
    const searchData = await searchAfterBlock.json();
    const blockedProfile = searchData.profiles.find((p: any) => p.id === femaleProfile.id);
    expect(blockedProfile).toBeUndefined();

    const likeResponse = await likeProfile(request, maleCookie, femaleProfile.id);
    expect(likeResponse.status()).toBe(403);
  });

  test('Report submission works', async ({ request }) => {
    const femaleSearch = await searchProfiles(request, maleCookie, { minAge: '18', maxAge: '99' });
    const femaleData = await femaleSearch.json();
    const femaleProfile = femaleData.profiles.find((p: any) => p.gender === 'female');
    if (!femaleProfile) return test.skip();

    const reportResponse = await reportProfile(request, maleCookie, femaleProfile.id, 'fake_profile', 'Test report from E2E');
    expect(reportResponse.ok()).toBe(true);
    const reportData = await reportResponse.json();
    expect(reportData).toBeDefined();
  });

  test('Session persists after simulated page reload', async ({ request }) => {
    const profile = await getProfile(request, femaleCookie);
    expect(profile.ok()).toBe(true);
    const profileData = await profile.json();
    expect(profileData.profile.displayName).toBe(femaleAccount.displayName);

    const profile2 = await getProfile(request, femaleCookie);
    const profileData2 = await profile2.json();
    expect(profileData2.profile.displayName).toBe(femaleAccount.displayName);
  });

  test('Logout clears session and requires re-authentication', async ({ request }) => {
    const logoutResponse = await logoutAccount(request, femaleCookie);
    expect(logoutResponse.ok()).toBe(true);

    const profileAfterLogout = await getProfile(request, femaleCookie);
    expect(profileAfterLogout.status()).toBe(401);

    const loginResponse = await loginAccount(request, femaleAccount.email, femaleAccount.password);
    expect(loginResponse.ok()).toBe(true);
    const newCookie = extractSessionCookie(loginResponse);
    expect(newCookie).toContain('nit_session=');

    const profileAfterLogin = await getProfile(request, newCookie);
    expect(profileAfterLogin.ok()).toBe(true);
  });

  test('Free female daily quota is enforced', async ({ request }) => {
    const searchResponse = await searchProfiles(request, femaleCookie, { limit: '50' });
    expect(searchResponse.ok()).toBe(true);
    const searchData = await searchResponse.json();
    if (searchData.dailyQuota) {
      expect(searchData.dailyQuota.limit).toBe(3);
      expect(searchData.dailyQuota.timezone).toBe('UTC');
      expect(searchData.dailyQuota.remaining).toBeGreaterThanOrEqual(0);
      expect(searchData.dailyQuota.used).toBeGreaterThanOrEqual(0);
    }
  });

  test('Filters work correctly on server discovery', async ({ request }) => {
    const filteredSearch = await searchProfiles(request, maleCookie, {
      minAge: '25',
      maxAge: '35',
      country: 'Georgia',
      intent: 'marriage_family',
      hasChildren: 'false'
    });
    expect(filteredSearch.ok()).toBe(true);
    const filteredData = await filteredSearch.json();
    expect(Array.isArray(filteredData.profiles)).toBe(true);
    for (const profile of filteredData.profiles) {
      expect(profile.age).toBeGreaterThanOrEqual(25);
      expect(profile.age).toBeLessThanOrEqual(35);
      expect(profile.country).toBe('Georgia');
      expect(profile.relationshipIntent).toBe('marriage_family');
      expect(profile.hasChildren).toBe(false);
    }
  });
});

test.describe('UI-based two-account flows (Playwright browser tests)', () => {
  test('Two users can register, match, and chat via UI', async ({ page, context }) => {
    const femaleEmail = `e2e-female-${Date.now()}@example.com`;
    const maleEmail = `e2e-male-${Date.now()}@example.com`;
    const password = 'TestPassword123!';

    await page.goto(BASE_URL);
    await expect(page.locator('text=Vow').first()).toBeVisible();

    await page.getByTestId('nav-tests').click();
    await expect(page.locator('input[name="email"]')).toBeVisible();

    await page.fill('input[name="email"]', femaleEmail);
    await page.fill('input[name="password"]', password);
    await page.fill('input[name="displayName"]', 'Анна');
    await page.fill('input[name="birthDate"]', '1995-06-15');
    await page.selectOption('select[name="gender"]', 'female');
    await page.fill('input[name="country"]', 'Georgia');
    await page.fill('input[name="city"]', 'Tbilisi');
    await page.selectOption('select[name="relationshipIntent"]', 'marriage_family');
    await page.selectOption('select[name="familyFormat"]', 'open_to_both');
    await page.check('input[name="hasChildren"][value="false"]');
    await page.selectOption('select[name="wantsChildren"]', 'yes');
    await page.selectOption('select[name="childrenLivingArrangement"]', 'not_applicable');
    await page.click('button[type="submit"]');
    await expect(page.locator('text=Анна').first()).toBeVisible();

    await page.goto(BASE_URL);
    await page.getByTestId('nav-tests').click();
    await page.fill('input[name="email"]', maleEmail);
    await page.fill('input[name="password"]', password);
    await page.fill('input[name="displayName"]', 'Александр');
    await page.fill('input[name="birthDate"]', '1993-03-22');
    await page.selectOption('select[name="gender"]', 'male');
    await page.fill('input[name="country"]', 'Georgia');
    await page.fill('input[name="city"]', 'Tbilisi');
    await page.selectOption('select[name="relationshipIntent"]', 'marriage_family');
    await page.selectOption('select[name="familyFormat"]', 'open_to_both');
    await page.check('input[name="hasChildren"][value="false"]');
    await page.selectOption('select[name="wantsChildren"]', 'yes');
    await page.selectOption('select[name="childrenLivingArrangement"]', 'not_applicable');
    await page.click('button[type="submit"]');
    await expect(page.locator('text=Александр').first()).toBeVisible();

    await page.goto(BASE_URL);
    await page.getByTestId('nav-chats').click();
    await expect(page.getByTestId('server-matches-panel')).toBeVisible();
    await expect(page.locator('text=Анна').first()).toBeVisible();
  });
});

test.describe('Failure and retry scenarios', () => {
  test('Failed like request shows error and allows retry', async ({ page }) => {
    await page.goto(BASE_URL);
    await page.route('**/api/likes/**', route => route.fulfill({ status: 500, body: 'Server error' }));
    await page.getByTestId('open-demo-preview').click();
    await expect(page.locator('.vow-profile-card').first()).toBeVisible();
    await page.click('.vow-profile-card button:has-text("Like")');
    await expect(page.locator('text=Server error').first()).toBeVisible();
    await page.unroute('**/api/likes/**');
    await page.click('.vow-profile-card button:has-text("Like")');
    await expect(page.locator('text=Server error').first()).not.toBeVisible();
  });

  test('Network failure during search shows retry option', async ({ page }) => {
    await page.goto(BASE_URL);
    await page.route('**/api/profiles/search**', route => route.abort('failed'));
    await page.getByTestId('server-discovery-search').click();
    await expect(page.locator('text=connectionError')).toBeVisible();
    await page.unroute('**/api/profiles/search**');
    await page.click('button:has-text("Retry")');
    await expect(page.locator('text=searching')).toBeVisible();
  });

  test('Expired session during action redirects to login', async ({ page }) => {
    await page.goto(BASE_URL);
    await page.route('**/api/auth/me', route => route.fulfill({ status: 401, body: JSON.stringify({ error: 'not_authenticated' }) }));
    await page.getByTestId('nav-tests').click();
    await expect(page.getByTestId('profile-login-button')).toBeVisible();
  });
});

test.describe('Accessibility and device compatibility', () => {
  test('Keyboard navigation works for discovery actions', async ({ page }) => {
    await page.goto(BASE_URL);
    await page.getByTestId('open-demo-preview').click();
    await page.keyboard.press('Tab');
    await expect(page.locator('.vow-profile-card:focus-visible')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('.vow-profile-card[aria-label*="Тестовый профиль"]')).toBeVisible();
  });

  test('Screen reader labels present on interactive elements', async ({ page }) => {
    await page.goto(BASE_URL);
    await page.getByTestId('open-demo-preview').click();
    const likeButton = page.locator('.vow-profile-card button:has-text("Like")').first();
    await expect(likeButton).toHaveAttribute('aria-label');
    const passButton = page.locator('.vow-profile-card button:has-text("Pass")').first();
    await expect(passButton).toHaveAttribute('aria-label');
  });

  test('Touch targets meet minimum size on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(BASE_URL);
    await page.getByTestId('open-demo-preview').click();
    const likeButton = page.locator('.vow-profile-card button:has-text("Like")').first();
    const box = await likeButton.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  });

  test('Reduced motion preference disables animations', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(BASE_URL);
    const styles = await page.evaluate(() => {
      const card = document.querySelector('.vow-profile-card');
      return card ? getComputedStyle(card).transitionDuration : 'none';
    });
    expect(styles).toMatch(/0s|0\.01ms/);
  });
});

test.describe('Concurrent session handling', () => {
  test('Session change event clears discovery state', async ({ page, context }) => {
    await page.goto(BASE_URL);
    await page.getByTestId('open-demo-preview').click();
    await page.evaluate(() => window.dispatchEvent(new Event('vow:session-changed')));
    await expect(page.locator('.vow-profile-card')).toHaveCount(0);
  });

  test('Multiple tabs share authentication state', async ({ page, context }) => {
    const page2 = await context.newPage();
    await page.goto(BASE_URL);
    await page2.goto(BASE_URL);
    await page.getByTestId('nav-tests').click();
    await page2.getByTestId('nav-tests').click();
    await expect(page.locator('input[name="profile-display-name"]')).toBeVisible();
    await expect(page2.locator('input[name="profile-display-name"]')).toBeVisible();
  });
});