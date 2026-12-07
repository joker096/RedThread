import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const baseURL = process.env.BRAND_CHECK_URL ?? 'http://127.0.0.1:3000';
const outDir = path.resolve('test-results/brand-check');
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const results = [];

async function inspect(label, contextOptions) {
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(String(err)));
  await page.goto(baseURL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1500);

  const data = await page.evaluate(() => {
    const links = Array.from(document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]'))
      .map(el => ({ rel: el.getAttribute('rel'), href: el.getAttribute('href'), sizes: el.getAttribute('sizes'), type: el.getAttribute('type') }));
    const header = document.querySelector('header');
    const img = header?.querySelector('img[src="/icon.svg"]');
    const brandText = header?.querySelector('span');
    const rect = img?.getBoundingClientRect();
    const cs = img ? getComputedStyle(img) : null;
    return {
      title: document.title,
      links,
      logo: img ? {
        src: img.getAttribute('src'),
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        width: rect?.width, height: rect?.height,
        x: rect?.x, y: rect?.y,
        borderRadius: cs?.borderRadius,
      } : null,
      brandText: brandText?.textContent?.trim() ?? null,
      headerHeight: header?.getBoundingClientRect().height ?? null,
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
    };
  });

  const shot = path.join(outDir, `${label}.png`);
  await page.screenshot({ path: shot, fullPage: false });
  results.push({ label, shot, data, errors: errors.slice(0, 5) });
  await context.close();
}

await inspect('desktop', { viewport: { width: 1365, height: 900 }, deviceScaleFactor: 1 });
await inspect('mobile', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

await browser.close();
console.log(JSON.stringify(results, null, 2));
