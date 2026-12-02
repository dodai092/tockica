// Netlify scheduled function: sends the booking mail waiting in the outbox (plan 2026-12-02, Task 3). Login mail is not
// here, Supabase sends that at once, so five minutes is enough for booking mail. Safe to repeat and to overlap.
// Settings: MAIL_SMTP_HOST, MAIL_SMTP_USER, MAIL_SMTP_PASSWORD, and MAIL_SMTP_PORT when it is not 587.
import { getPool } from '../db/pool.js';
import { createMailer } from '../mailer.js';
import { sendPending } from '../outbox-sender.js';

const PER_SWEEP = 40;
const BUDGET_MS = 15000; // scheduled functions are cut off at 30 seconds, and a mail sent just before the cut would go out twice

export const sendMail = ({ pool = getPool, env = process.env, makeMailer = createMailer, now = () => new Date() } = {}) =>
  async () => {
    const db = pool(env);
    if (!db) return new Response('No database', { status: 503 });
    if (!env.MAIL_SMTP_HOST || !env.MAIL_SMTP_USER || !env.MAIL_SMTP_PASSWORD) return new Response('No mail settings', { status: 503 });
    const mailer = makeMailer({ host: env.MAIL_SMTP_HOST, port: env.MAIL_SMTP_PORT || 587, user: env.MAIL_SMTP_USER, password: env.MAIL_SMTP_PASSWORD });
    try {
      const result = await sendPending(db, mailer, now(), { limit: PER_SWEEP, budgetMs: BUDGET_MS });
      if (result.failed > 0) console.error(`${result.failed} mail(s) in the outbox failed or were too old. Run npm run outbox to see why.`);
      return Response.json(result);
    } finally {
      mailer.close?.();
    }
  };

export default sendMail();

export const config = { schedule: '*/5 * * * *' };
