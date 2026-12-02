// Sends the mail the rules wrote into the outbox (plan 2026-12-02, Task 2). One row at a time, each in its own
// transaction, so a slow provider holds no more than one row, and two sweeps at once take different rows.
import { inTransaction } from './db/tx.js';
import { renderMail, MailError } from './mailer.js';

const MAX_AGE_MS = 48 * 3600 * 1000; // a confirmation two days late only confuses
const MAX_ATTEMPTS = 5; // for an unexpected error. An unreachable provider is not the mail's fault: it waits, up to MAX_AGE_MS
const MAX_WAIT_MINUTES = 30;

/**
 * One sweep. Returns how many mails were sent, left for a later try, and given up on. A crash between the provider's
 * answer and the commit can send one mail twice: the provider has no idempotency key, so that is accepted.
 * Mail goes out in order: if the oldest pending mail is waiting for its next try, the sweep ends. `budgetMs` ends the
 * sweep when that much real time has passed, so a slow provider cannot run the function past its time limit.
 */
export async function sendPending(db, mailer, now = new Date(), { limit = 20, budgetMs = Infinity } = {}) {
  const started = Date.now();
  const result = { sent: 0, retry: 0, failed: 0 };
  const tooOld = await db.query(
    `update outbox set status = 'failed', last_error = 'too old' where status = 'pending' and created_at < $1 returning id`,
    [new Date(now.getTime() - MAX_AGE_MS).toISOString()]
  );
  result.failed += tooOld.rows.length;

  for (let i = 0; i < limit && Date.now() - started < budgetMs; i += 1) {
    const outcome = await inTransaction(db, async (tx) => {
      const row = (
        await tx.query(
          `select * from outbox where status = 'pending' order by created_at, id limit 1 for update skip locked`
        )
      ).rows[0];
      if (!row) return 'empty';
      if (row.retry_after && new Date(row.retry_after) > now) return 'empty'; // still waiting, and nothing may pass it
      try {
        const { text, html } = renderMail({ body: row.body, actionLabel: row.action_label, actionUrl: row.action_url });
        await mailer.send({ from: row.from_email, to: row.to_email, subject: row.subject, text, html });
        await tx.query(`update outbox set status = 'sent', sent_at = $2, attempts = attempts + 1 where id = $1`, [row.id, now.toISOString()]);
        return 'sent';
      } catch (e) {
        const error = String(e.message ?? e).slice(0, 500);
        if (e instanceof MailError && e.kind === 'rejected') {
          await tx.query(`update outbox set status = 'failed', last_error = $2 where id = $1`, [row.id, error]);
          return 'failed';
        }
        // The provider could not be reached, or something unexpected broke. Either way the row waits and is counted.
        const attempts = row.attempts + 1;
        const unreachable = e instanceof MailError;
        if (!unreachable && attempts >= MAX_ATTEMPTS) {
          await tx.query(`update outbox set status = 'failed', attempts = $2, last_error = $3 where id = $1`, [row.id, attempts, error]);
          return 'failed';
        }
        const retryAfter = new Date(now.getTime() + Math.min(2 ** attempts, MAX_WAIT_MINUTES) * 60000).toISOString();
        await tx.query(`update outbox set attempts = $2, last_error = $3, retry_after = $4 where id = $1`, [row.id, attempts, error, retryAfter]);
        return unreachable ? 'down' : 'retry';
      }
    });
    if (outcome === 'empty') break;
    if (outcome === 'down') {
      result.retry += 1;
      break; // the provider is down, so do not try the rest now
    }
    result[outcome] += 1;
  }
  return result;
}

/** For Antun and the function log: how much mail is waiting, how long the oldest has waited, and why mail failed. */
export async function outboxSummary(db, now = new Date()) {
  const counts = Object.fromEntries((await db.query('select status, count(*)::int as n from outbox group by status')).rows.map((r) => [r.status, r.n]));
  const oldest = (await db.query(`select min(created_at) as at from outbox where status = 'pending'`)).rows[0].at;
  const errors = (await db.query('select last_error from outbox where last_error is not null order by id desc limit 5')).rows;
  return {
    pending: counts.pending ?? 0,
    sent: counts.sent ?? 0,
    failed: counts.failed ?? 0,
    oldestPendingMinutes: oldest ? Math.floor((now.getTime() - new Date(oldest).getTime()) / 60000) : null,
    lastErrors: errors.map((r) => r.last_error),
  };
}
