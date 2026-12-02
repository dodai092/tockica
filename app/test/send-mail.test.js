// The scheduled function that sends the outbox (plan 2026-12-02, Task 3).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { openTestDb } from './db.js';
import { sendMail } from '../server/functions/send-mail.js';
import { MailError } from '../server/mailer.js';

let db;
const NOW = new Date('2026-12-22T10:00:00Z');
const ENV = { MAIL_API_KEY: 'key-123' };

before(async () => {
  db = await openTestDb();
  const dir = new URL('../server/db/migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
});
after(() => db.close());
beforeEach(async () => {
  await db.exec('delete from outbox');
  await db.query(`insert into outbox (to_email, subject, body, created_at) values ('a@x.test', 'S', 'B', $1)`, [new Date(NOW.getTime() - 60000).toISOString()]);
});

const run = (over = {}) => sendMail({ pool: () => db, env: ENV, now: () => NOW, makeMailer: () => ({ send: async () => ({ id: 'm1' }) }), ...over })();
const status = async () => (await db.query('select status from outbox')).rows[0].status;

test('without a database or a key it answers 503 and sends nothing', async () => {
  let asked = 0;
  const makeMailer = () => ((asked += 1), { send: async () => ({}) });
  assert.equal((await run({ pool: () => null, makeMailer })).status, 503);
  assert.equal((await run({ env: {}, makeMailer })).status, 503);
  assert.equal(asked, 0);
  assert.equal(await status(), 'pending');
});

test('with a key and no provider adapter it answers 503 and the mail waits', async () => {
  const makeMailer = () => { throw new Error('No mail provider chosen yet'); };
  assert.equal((await run({ makeMailer })).status, 503);
  assert.equal(await status(), 'pending');
});

test('it sends the pending mail and answers the counts', async () => {
  let key;
  const res = await run({ makeMailer: ({ apiKey }) => ((key = apiKey), { send: async () => ({ id: 'm1' }) }) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { sent: 1, retry: 0, failed: 0 });
  assert.equal(key, 'key-123');
  assert.equal(await status(), 'sent');
});

test('mail that fails is logged, without the key', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...a) => logged.push(a.join(' ')));
  await run({ makeMailer: () => ({ send: async () => { throw new MailError('rejected', 'invalid address'); } }) });
  assert.equal(logged.length, 1);
  assert.match(logged[0], /1 mail/);
  assert.ok(!logged[0].includes('key-123'));
});

test('the function is scheduled every 5 minutes and, with no database, answers 503', async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const fn = await import('../server/functions/send-mail.js');
    assert.equal(fn.config.schedule, '*/5 * * * *');
    assert.equal((await fn.default()).status, 503);
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});
