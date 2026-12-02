// Review Focus 4 of plan 2026-12-02: two sweeps at once (a slow run and the next schedule tick) send each mail once.
// Needs real Postgres with several connections, so PGlite cannot show it. Skipped without DATABASE_URL, which must be a
// TEST database: this file only touches its own throwaway schema, which is dropped afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import pg from 'pg';
import { sendPending } from '../server/outbox-sender.js';

const real = Boolean(process.env.DATABASE_URL);

test('two sweeps at once send each of 10 mails exactly once', { skip: !real && 'needs DATABASE_URL (a test database)' }, async () => {
  const schema = `t_outbox_${Math.random().toString(36).slice(2, 8)}`;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 4 });
  pool.on('connect', (client) => client.query(`set search_path to ${schema}`));
  try {
    await pool.query(`create schema ${schema}`);
    const dir = new URL('../server/db/migrations/', import.meta.url);
    const client = await pool.connect();
    try {
      for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await client.query(readFileSync(new URL(f, dir), 'utf8'));
    } finally {
      client.release();
    }
    for (let i = 0; i < 10; i += 1) await pool.query(`insert into outbox (to_email, subject, body) values ($1, 's', 'b')`, [`m${i}@x.test`]);

    const sent = [];
    const mailer = { send: async (mail) => (await new Promise((r) => setTimeout(r, 30)), sent.push(mail.to), { id: 'x' }) };
    const [a, b] = await Promise.all([sendPending(pool, mailer), sendPending(pool, mailer)]);

    assert.equal(sent.length, 10);
    assert.equal(new Set(sent).size, 10, 'a mail went out twice');
    assert.equal(a.sent + b.sent, 10);
  } finally {
    await pool.query(`drop schema if exists ${schema} cascade`).catch(() => {});
    await pool.end();
  }
});
