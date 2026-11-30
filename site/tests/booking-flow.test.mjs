// Booking on the bike map against the app's routes (option A, 2026-11-27). One press books, the ring goes round the
// bike, a check appears when the app confirms. The app's answers are faked, so every outcome can be driven. The
// browser's clock is set after the opening day, so any build works. Needs a build (dist/).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright';
import { fakeBookingApp, ME, PASSWORD } from './fake-booking-app.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const PORT = 4342;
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

const NOW = new Date('2027-01-11T08:00:00+01:00');
const SOON = '2027-01-13T17:30:00+01:00';
const klass = (over = {}) => {
  const c = { id: 'c1', startsAt: SOON, name: 'Riders Room', instructor: 'Mirna', capacity: 20, takenBikes: [1, 4] };
  Object.assign(c, over);
  return { ...c, freeBikes: c.capacity - c.takenBikes.length };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The schedule with a live feed and a fake booking app. Every POST waits until the test answers it with
 * `answer(status, body)` or `drop()`. `mine` is what GET /api/bookings returns, null makes it fail.
 */
async function open({ signedIn = true, classes = [klass()], width = 390, path = '/raspored' } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.install({ time: NOW });
  const app = { posts: [], gets: 0, held: [], mine: { bookings: [], waitlist: [] }, classes };
  await page.route('**/api/schedule.json', (route) => route.fulfill({ json: { source: 'app', classes: app.classes } }));
  app.login = await fakeBookingApp(page, { signedIn });
  const hold = async (route) => {
    app.posts.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    const [status, body] = await new Promise((r) => app.held.push(r));
    return status ? route.fulfill({ status, json: body }) : route.abort();
  };
  await page.route('**/api/bookings', (route) => {
    if (route.request().method() === 'POST') return hold(route);
    app.gets += 1;
    return app.mine ? route.fulfill({ json: app.mine }) : route.abort();
  });
  await page.route('**/api/waitlist', hold);
  if (signedIn) await page.addInitScript(() => localStorage.setItem('tockica.login-hint', '1'));
  await page.goto(`${origin}${path}`);
  await page.waitForSelector('[data-schedule][data-feed-live]');
  const day = page.locator('[data-day="2027-01-13"]:visible');
  if (await day.count()) await day.click();
  const sheet = page.locator('dialog[data-bike-sheet]');
  const t = {
    page,
    app,
    errors,
    sheet,
    bike: (n) => sheet.locator(`button[data-bike="${n}"]`),
    go: sheet.locator('[data-continue]'),
    status: () => sheet.locator('[data-book-status]').innerText(),
    note: () => sheet.locator('[data-book-note]').innerText(),
    openSheet: async () => {
      await page.locator('[data-class-id="c1"] a.sched-action:visible').first().click();
      await sheet.waitFor({ state: 'visible' });
    },
    pick: async (n = 7) => {
      await t.openSheet();
      await t.bike(n).click();
    },
    answer: async (status, body = {}) => {
      for (let i = 0; i < 100 && !app.held.length; i++) await wait(20);
      assert.ok(app.held.length, 'a request is waiting');
      app.held.shift()([status, body]);
      await wait(150);
    },
    drop: () => t.answer(0),
    until: async (fn, what) => {
      for (let i = 0; i < 100; i++) {
        if (await fn()) return;
        await wait(30);
      }
      assert.fail(`never: ${what}`);
    },
    says: (text) => t.until(async () => (await t.status()).includes(text), text),
    done: async () => {
      assert.deepEqual(errors, []);
      await page.close();
    },
  };
  return t;
}
const state = (t, n = 7) => t.bike(n).getAttribute('data-state');

test('the free-cancel time shows before the press, six hours before the class', async () => {
  const t = await open();
  await t.pick();
  assert.match(await t.note(), /Besplatno otkazivanje do .*13\. 01\..*11:30/);
  assert.equal(await t.go.innerText(), 'Rezerviraj bicikl 7');
  await t.done();
});

test('under six hours before the class the note says cancelling is no longer free', async () => {
  const t = await open({ classes: [klass({ startsAt: '2027-01-11T12:00:00+01:00' })] });
  await t.page.locator('[data-day="2027-01-11"]:visible').click();
  await t.pick();
  assert.match(await t.note(), /manje od 6 sati/);
  await t.done();
});

test('one press books: ring while waiting, map locked, then a check on the bike', async () => {
  const t = await open();
  await t.pick();
  await t.go.click();
  await t.says('Rezerviramo bicikl 7');
  assert.equal(await state(t), 'busy');
  assert.equal(await t.go.isDisabled(), true);
  assert.equal(await t.bike(8).isDisabled(), true, 'no other bike while booking');
  await t.go.click({ force: true });
  assert.deepEqual(t.app.posts, [{ path: '/api/bookings', body: { classId: 'c1', bikeNo: 7 } }]);
  // The feed may already show the bike as taken. That is our own booking, not someone else's.
  t.app.classes = [klass({ takenBikes: [1, 4, 7] })];
  await t.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await wait(300);
  assert.equal(await state(t), 'busy');
  assert.doesNotMatch(await t.sheet.innerText(), /upravo zauzet/);
  await t.answer(201, { id: 'bk_1' });
  await t.says('Rezervirano: bicikl 7.');
  assert.equal(await state(t), 'done');
  assert.equal(await t.bike(7).locator('[data-bike-check]').isVisible(), true);
  assert.equal(await t.go.isVisible(), false);
  assert.equal(await t.sheet.locator('[data-book-back]').isVisible(), true);
  assert.equal(await t.page.evaluate(() => sessionStorage.getItem('tockica.choice')), null, 'the kept pick is gone');
  await t.sheet.locator('[data-book-back]').click();
  await t.until(async () => !(await t.sheet.isVisible()), 'closed');
  await t.done();
});

test('after 8 s it says it is still working, and it does not give up at 30 s', async () => {
  const t = await open();
  await t.pick();
  await t.go.click();
  await t.page.clock.fastForward(8500);
  await t.says('Još traje');
  await t.page.clock.fastForward(22000);
  assert.equal(await state(t), 'busy');
  await t.answer(201, { id: 'bk_1' });
  await t.says('Rezervirano');
  await t.done();
});

test('a bike just taken: says so, frees the map, and another bike can be booked', async () => {
  const t = await open();
  await t.pick();
  await t.go.click();
  t.app.classes = [klass({ takenBikes: [1, 4, 7] })];
  await t.answer(409, { code: 'bike_taken' });
  await t.until(async () => (await t.sheet.innerText()).includes('Bicikl 7 je upravo zauzet'), 'taken message');
  await t.until(() => t.bike(7).isDisabled(), 'bike 7 disabled');
  assert.equal(await t.bike(8).isDisabled(), false);
  await t.bike(8).click();
  await t.go.click();
  await t.answer(201, { id: 'bk_2' });
  await t.says('Rezervirano: bicikl 8.');
  await t.done();
});

for (const [code, text] of [
  ['booking_not_open', 'Rezervacije se otvaraju 21. prosinca'],
  ['already_booked', 'Već imaš bicikl'],
  ['not_bookable', 'više se ne može rezervirati'],
  ['no_credit', 'Nemaš dostupnih kredita'],
  ['waiver_required', 'Rezervacija nije uspjela'],
]) {
  test(`refused (${code}): says why, and no check appears`, async () => {
    const t = await open();
    await t.pick();
    await t.go.click();
    await t.answer(409, { code });
    await t.says(text);
    assert.notEqual(await state(t), 'done');
    assert.notEqual(await state(t), 'busy');
    await t.done();
  });
}

for (const [what, lose] of [
  ['the connection drops', (t) => t.drop()],
  ['the app answers 502', (t) => t.answer(502, {})],
  ['no answer for 45 s', async (t) => void (await t.page.clock.fastForward(45500))],
]) {
  test(`${what}: it does not guess, and Check again only reads`, async () => {
    const t = await open();
    await t.pick();
    await t.go.click();
    await t.until(() => t.app.posts.length === 1, 'sent');
    await lose(t);
    await t.says('Ne znamo je li rezervacija spremljena');
    assert.notEqual(await state(t), 'done');
    t.app.mine = { bookings: [{ id: 'bk_1', classId: 'c1', bikeNo: 7 }], waitlist: [] };
    await t.go.click();
    await t.says('Rezervirano: bicikl 7.');
    assert.equal(t.app.posts.length, 1, 'no second booking request');
    assert.equal(t.app.gets, 1);
    await t.done();
  });
}

test('Check again: not there yet stays unknown, and after 70 s it is safe to say it was not saved', async () => {
  const t = await open();
  await t.pick();
  await t.go.click();
  await t.drop();
  await t.says('Ne znamo');
  await t.go.click();
  await t.says('se još ne vidi');
  assert.equal(await t.bike(8).isDisabled(), true, 'still locked');
  await t.page.clock.fastForward(71000);
  await t.go.click();
  await t.says('nije spremljena');
  assert.equal(await t.bike(8).isDisabled(), false);
  assert.equal(t.app.posts.length, 1);
  await t.go.click();
  await t.answer(201, { id: 'bk_2' });
  await t.says('Rezervirano: bicikl 7.');
  await t.done();
});

test('Check again that cannot read keeps it unknown', async () => {
  const t = await open();
  await t.pick();
  await t.go.click();
  await t.drop();
  await t.says('Ne znamo');
  t.app.mine = null;
  await t.go.click();
  await wait(300);
  await t.says('Ne znamo');
  assert.equal(await t.go.innerText(), 'Provjeri ponovno');
  assert.equal(t.app.posts.length, 1);
  await t.done();
});

test('closing while it books and opening again shows the same booking, and sends nothing twice', async () => {
  const t = await open();
  await t.pick();
  await t.go.click();
  await t.until(() => t.app.posts.length === 1, 'sent');
  await t.sheet.locator('[data-sheet-close]').click();
  await t.until(async () => !(await t.sheet.isVisible()), 'closed');
  await t.openSheet();
  await t.says('Rezerviramo bicikl 7');
  assert.equal(await state(t), 'busy');
  await t.answer(201, { id: 'bk_1' });
  await t.says('Rezervirano: bicikl 7.');
  assert.equal(t.app.posts.length, 1);
  await t.done();
});

test('signed out: sign in, come back to the map with the pick, and nothing is booked until the press', async () => {
  const t = await open({ signedIn: false });
  await t.pick();
  await t.go.click();
  await t.sheet.locator('input[name="email"]').fill(ME.email);
  await t.sheet.locator('input[name="password"]').fill(PASSWORD);
  await t.sheet.locator('[data-login-submit]').click();
  await t.until(() => t.go.isVisible(), 'back on the map');
  assert.equal(await t.go.innerText(), 'Rezerviraj bicikl 7');
  assert.equal(t.app.posts.length, 0);
  await t.go.click();
  await t.answer(201, { id: 'bk_1' });
  await t.says('Rezervirano');
  await t.done();
});

test('a session that has ended: back to the sign-in step, no check', async () => {
  const t = await open();
  await t.pick();
  await t.go.click();
  await t.answer(401, { error: 'Sign in first' });
  await t.until(() => t.sheet.locator('input[name="email"]').isVisible(), 'sign-in step');
  await t.done();
});

const FULL = Array.from({ length: 20 }, (_, i) => i + 1);

test('a full class: one press joins the waiting list', async () => {
  const t = await open({ classes: [klass({ takenBikes: FULL })] });
  await t.openSheet();
  assert.equal(await t.go.innerText(), 'Dodaj me na listu čekanja');
  await t.go.click();
  await t.says('Dodajemo te na listu čekanja');
  await t.answer(201, { ok: true });
  await t.says('Na listi čekanja si.');
  assert.deepEqual(t.app.posts, [{ path: '/api/waitlist', body: { classId: 'c1' } }]);
  await t.done();
});

test('waiting list, a place came free meanwhile: says to pick a bike', async () => {
  const t = await open({ classes: [klass({ takenBikes: FULL })] });
  await t.openSheet();
  await t.go.click();
  t.app.classes = [klass({ takenBikes: FULL.filter((n) => n !== 5) })];
  await t.answer(409, { code: 'not_full' });
  await t.until(async () => (await t.sheet.innerText()).includes('Oslobodilo se mjesto'), 'message');
  await t.until(async () => !(await t.bike(5).isDisabled()), 'bike 5 free');
  await t.until(
    async () => (await t.sheet.locator('[data-sheet-title]').innerText()) === 'Odaberi bicikl',
    'map title'
  );
  await t.done();
});

test('waiting list, lost connection: Check again reads the list', async () => {
  const t = await open({ classes: [klass({ takenBikes: FULL })] });
  await t.openSheet();
  await t.go.click();
  await t.drop();
  await t.says('Ne znamo jesi li na listi');
  t.app.mine = { bookings: [], waitlist: [{ classId: 'c1' }] };
  await t.go.click();
  await t.says('Na listi čekanja si.');
  assert.equal(t.app.posts.length, 1);
  await t.done();
});

test('English page, desktop: the same flow in English', async () => {
  const t = await open({ path: '/en/schedule', width: 1280 });
  await t.pick();
  assert.match(await t.note(), /Free cancellation until/);
  await t.go.click();
  await t.says('Booking bike 7');
  await t.answer(201, { id: 'bk_1' });
  await t.says('Booked: bike 7.');
  await t.done();
});
