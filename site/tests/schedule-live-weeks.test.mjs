// The weeks on the schedule page come from the booking app's feed. The page is built once with sample weeks, and the app's
// classes can fall in other weeks: seen 2026-11-27, 34 live classes and an empty schedule. Needs a build (dist/).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const PORT = 4341;
const origin = `http://127.0.0.1:${PORT}`;
let browser;
let server;

before(async () => {
  browser = await chromium.launch();
  server = spawn('npx', ['--no-install', 'astro', 'preview', '--host', '127.0.0.1', '--port', String(PORT)], {
    cwd: root,
    stdio: 'ignore',
    detached: true,
  });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(origin)).ok) return;
    } catch {
      // still starting
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('preview did not start');
});

after(async () => {
  await browser?.close();
  if (server?.pid) {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
});

const DAY = 864e5;
// A Wednesday well past the sample weeks, and the Wednesday after it.
const wednesday = (weeksOn) => {
  const d = new Date(Date.now() + (200 + weeksOn * 7) * DAY);
  d.setUTCDate(d.getUTCDate() + ((3 - d.getUTCDay() + 7) % 7));
  d.setUTCHours(11, 0, 0, 0);
  return d;
};
const klass = (id, at) => ({
  id,
  startsAt: at.toISOString(),
  name: 'Riders Room',
  instructor: 'Mirna',
  capacity: 20,
  freeBikes: 20,
  takenBikes: [],
});

async function open(width, feed) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/schedule.json', (route) => route.fulfill({ json: feed }));
  await page.goto(`${origin}/raspored`);
  await page.waitForSelector('[data-schedule][data-feed-live]');
  return { page, errors };
}
const shownRows = (page) =>
  page.locator('[data-class-id]:visible').evaluateAll((els) => els.map((e) => e.getAttribute('data-class-id')));
const label = (page) => page.locator('[data-week-label]').innerText();
const dm = (d) => `${String(d.getUTCDate()).padStart(2, '0')}. ${String(d.getUTCMonth() + 1).padStart(2, '0')}.`;

for (const width of [390, 1280]) {
  test(`${width}px: live classes in weeks the build did not make are shown, and the arrows walk those weeks`, async () => {
    const [first, second] = [wednesday(0), wednesday(1)];
    const { page, errors } = await open(width, {
      source: 'app',
      classes: [klass('live-1', first), klass('live-2', second)],
    });
    assert.deepEqual(await shownRows(page), ['live-1']);
    assert.ok((await label(page)).includes(dm(new Date(first - 2 * DAY))), 'the label is the first live week');
    assert.equal(await page.locator('[data-week-prev]').isDisabled(), true, 'no week before the first');
    await page.locator('[data-week-next]').click();
    assert.deepEqual(await shownRows(page), ['live-2']);
    assert.equal(await page.locator('[data-week-next]').isDisabled(), true, 'no week after the last');
    await page.locator('[data-week-prev]').click();
    assert.deepEqual(await shownRows(page), ['live-1']);
    const visibleStrips = await page.locator('[data-week-strip]:visible').count();
    assert.equal(visibleStrips, width < 768 ? 1 : 0, 'one day strip on a phone, none on desktop');
    const dayNumbers = await page.locator('[data-day-panel]:not([hidden])').count();
    assert.equal(dayNumbers, 7, 'seven days of one week');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('the chosen day stays chosen when the feed is read again', async () => {
  const [first, second] = [wednesday(0), wednesday(1)];
  const { page } = await open(390, { source: 'app', classes: [klass('live-1', first), klass('live-2', second)] });
  await page.locator('[data-week-next]').click();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(500);
  assert.deepEqual(await shownRows(page), ['live-2']);
  await page.close();
});
