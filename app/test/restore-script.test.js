// The restore script's safety guard (plan 2026-12-02, Task 5): it must never restore into the live database, and it must
// say so before it touches a tool or a connection. The restore itself is proved by the drill in the plan, not here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/restore.sh', import.meta.url));
const LIVE = 'postgresql://postgres.liveref:secret-1@aws-0-eu.pooler.supabase.com:5432/postgres';
// A PATH with only sed, so a missing tool is missing, whatever this computer has installed.
const bin = mkdtempSync(join(tmpdir(), 'restore-test-'));
symlinkSync('/usr/bin/sed', join(bin, 'sed'));
const run = (args, env = {}) =>
  spawnSync('/bin/bash', [script, ...args], { encoding: 'utf8', env: { PATH: bin, ...env } });

test('without the three arguments it prints the usage and exits 2', () => {
  const r = run([], { DATABASE_URL: LIVE });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/i);
});

test('without DATABASE_URL it refuses, because it could not tell the live database from the target', () => {
  const r = run(['./2026-12-02', 'key.txt', LIVE]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /DATABASE_URL/);
});

test('the live database is refused, whatever the password or the query string', () => {
  for (const target of [LIVE, LIVE.replace('secret-1', 'other'), `${LIVE}?sslmode=require`, `${LIVE}/`]) {
    const r = run(['./2026-12-02', 'key.txt', target], { DATABASE_URL: LIVE });
    assert.equal(r.status, 1, target);
    assert.match(r.stderr, /live database/i, target);
  }
});

test('another project on the same pooler host passes the guard and then stops at the missing tools', () => {
  const r = run(['./2026-12-02', 'key.txt', LIVE.replace('liveref', 'scratchref')], { DATABASE_URL: LIVE });
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /live database/i);
  assert.match(r.stderr, /age|pg_restore|psql/);
});
