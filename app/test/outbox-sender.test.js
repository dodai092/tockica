// Sending the outbox (plan 2026-12-02, Task 2). A fake mailer, PGlite, a fixed clock.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { openTestDb } from './db.js';
import { sendPending, outboxSummary } from '../server/outbox-sender.js';
import { MailError } from '../server/mailer.js';

let db;
const NOW = new Date('2026-12-22T10:00:00Z');
const at = (minutes) => new Date(NOW.getTime() + minutes * 60000).toISOString();

before(async () => {
  db = await openTestDb();
  const dir = new URL('../server/db/migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
});
after(() => db.close());
beforeEach(() => db.exec('delete from outbox'));

/** A mailer that records what it was asked to send. `act(mail, n)` may throw. */
const mailer = (act = () => {}) => {
  const sent = [];
  return { sent, send: async (mail) => (sent.push(mail), act(mail, sent.length), { id: `m${sent.length}` }) };
};
const add = (to, minutesAgo = 1, extra = {}) =>
  db.query(
    `insert into outbox (to_email, subject, body, created_at, attempts, action_label, action_url, from_email)
     values ($1, 'Predmet', 'Bok', $2, $3, $4, $5, $6)`,
    [to, at(-minutesAgo), extra.attempts ?? 0, extra.label ?? null, extra.url ?? null, extra.from ?? 'info@tockicanai.hr']
  );
const row = async (to) => (await db.query('select status, attempts, last_error, sent_at, retry_after from outbox where to_email = $1', [to])).rows[0];
const down = () => { throw new MailError('unavailable', 'Brevo answered 503'); };

test('sends the oldest pending first and marks it sent', async () => {
  await add('late@x.test', 1);
  await add('early@x.test', 5);
  const m = mailer();
  assert.deepEqual(await sendPending(db, m, NOW), { sent: 2, retry: 0, failed: 0 });
  assert.deepEqual(m.sent.map((s) => s.to), ['early@x.test', 'late@x.test']);
  const r = await row('early@x.test');
  assert.deepEqual([r.status, r.attempts, new Date(r.sent_at).toISOString()], ['sent', 1, NOW.toISOString()]);
  assert.equal(m.sent[0].from, 'info@tockicanai.hr');
  assert.equal(m.sent[0].subject, 'Predmet');
});

test('the button label and url reach the mailer in the text and the html', async () => {
  await add('a@x.test', 1, { label: 'Otkaži rezervaciju', url: 'https://tockicanai.hr/moj-racun' });
  const m = mailer();
  await sendPending(db, m, NOW);
  assert.ok(m.sent[0].text.endsWith('Otkaži rezervaciju: https://tockicanai.hr/moj-racun'));
  assert.match(m.sent[0].html, /<a href="https:\/\/tockicanai\.hr\/moj-racun"/);
});

test('a rejected mail fails at once and the next one is still sent', async () => {
  await add('bad@x.test', 5);
  await add('good@x.test', 1);
  const m = mailer((mail) => { if (mail.to === 'bad@x.test') throw new MailError('rejected', 'invalid address'); });
  assert.deepEqual(await sendPending(db, m, NOW), { sent: 1, retry: 0, failed: 1 });
  const bad = await row('bad@x.test');
  assert.deepEqual([bad.status, bad.last_error, bad.attempts], ['failed', 'invalid address', 0]);
  assert.equal((await row('good@x.test')).status, 'sent');
});

test('when the provider is down the first row is retried in 2 minutes and the sweep stops', async () => {
  await add('first@x.test', 5);
  await add('second@x.test', 1);
  const m = mailer(down);
  assert.deepEqual(await sendPending(db, m, NOW), { sent: 0, retry: 1, failed: 0 });
  assert.equal(m.sent.length, 1, 'no second try while it is down');
  const first = await row('first@x.test');
  assert.deepEqual([first.status, first.attempts, first.last_error, new Date(first.retry_after).toISOString()], ['pending', 1, 'Brevo answered 503', at(2)]);
  assert.deepEqual([(await row('second@x.test')).attempts, (await row('second@x.test')).status], [0, 'pending']);
});

test('a sweep before retry_after sends nothing, one after it sends, oldest first, each once', async () => {
  await add('first@x.test', 5);
  await add('second@x.test', 1);
  await sendPending(db, mailer(down), NOW);
  const early = mailer();
  // The first row waits, so the second goes out while the provider is back.
  assert.equal((await sendPending(db, early, new Date(at(1)))).sent, 1);
  assert.deepEqual(early.sent.map((s) => s.to), ['second@x.test']);
  const later = mailer();
  assert.equal((await sendPending(db, later, new Date(at(2)))).sent, 1);
  assert.deepEqual(later.sent.map((s) => s.to), ['first@x.test']);
  assert.equal((await sendPending(db, mailer(), new Date(at(3)))).sent, 0);
});

test('the wait doubles with every failed attempt', async () => {
  await add('a@x.test', 1, { attempts: 3 });
  await sendPending(db, mailer(down), NOW);
  assert.equal(new Date((await row('a@x.test')).retry_after).toISOString(), at(16));
});

test('the fifth failed attempt marks the row failed', async () => {
  await add('a@x.test', 1, { attempts: 4 });
  assert.deepEqual(await sendPending(db, mailer(down), NOW), { sent: 0, retry: 0, failed: 1 });
  const r = await row('a@x.test');
  assert.deepEqual([r.status, r.attempts, r.last_error], ['failed', 5, 'Brevo answered 503']);
});

test('rows older than 48 hours are failed as too old and never sent', async () => {
  await add('old@x.test', 49 * 60);
  await add('fresh@x.test', 1);
  const m = mailer();
  assert.deepEqual(await sendPending(db, m, NOW), { sent: 1, retry: 0, failed: 1 });
  assert.deepEqual(m.sent.map((s) => s.to), ['fresh@x.test']);
  const old = await row('old@x.test');
  assert.deepEqual([old.status, old.last_error], ['failed', 'too old']);
});

test('a sent row is not sent again by the next sweep', async () => {
  await add('a@x.test');
  const m = mailer();
  await sendPending(db, m, NOW);
  await sendPending(db, m, new Date(at(5)));
  assert.equal(m.sent.length, 1);
});

test('limit stops the sweep', async () => {
  for (const n of [1, 2, 3, 4, 5]) await add(`m${n}@x.test`, 10 - n);
  const m = mailer();
  assert.equal((await sendPending(db, m, NOW, { limit: 2 })).sent, 2);
  assert.equal((await sendPending(db, m, NOW)).sent, 3);
});

test('an unexpected error is counted as an attempt and does not block the mails behind it', async () => {
  await add('boom@x.test', 5);
  await add('fine@x.test', 1);
  const m = mailer((mail) => { if (mail.to === 'boom@x.test') throw new TypeError('bug in the adapter'); });
  assert.deepEqual(await sendPending(db, m, NOW), { sent: 1, retry: 1, failed: 0 });
  const boom = await row('boom@x.test');
  assert.deepEqual([boom.status, boom.attempts, boom.last_error], ['pending', 1, 'bug in the adapter']);
  assert.equal((await row('fine@x.test')).status, 'sent');
});

test('outboxSummary counts by status, gives the age of the oldest pending mail and the last errors', async () => {
  await add('a@x.test', 90);
  await add('b@x.test', 5);
  await add('c@x.test', 3);
  await db.exec(`update outbox set status = 'sent' where to_email = 'c@x.test'`);
  for (const n of [1, 2, 3, 4, 5, 6]) {
    await add(`f${n}@x.test`, 20 - n);
    await db.query(`update outbox set status = 'failed', last_error = $2 where to_email = $1`, [`f${n}@x.test`, `error ${n}`]);
  }
  assert.deepEqual(await outboxSummary(db, NOW), {
    pending: 2,
    sent: 1,
    failed: 6,
    oldestPendingMinutes: 90,
    lastErrors: ['error 6', 'error 5', 'error 4', 'error 3', 'error 2'],
  });
});

test('outboxSummary of an empty outbox', async () => {
  assert.deepEqual(await outboxSummary(db, NOW), { pending: 0, sent: 0, failed: 0, oldestPendingMinutes: null, lastErrors: [] });
});
