// Netlify scheduled function: sends the booking mail waiting in the outbox (plan 2026-12-02, Task 3). Login mail is not
// here, Supabase sends that at once, so five minutes is enough for booking mail. Safe to repeat and to overlap.
import { getPool } from '../db/pool.js';
import { createMailer } from '../mailer.js';
import { sendPending } from '../outbox-sender.js';

export const sendMail = ({ pool = getPool, env = process.env, makeMailer = createMailer, now = () => new Date() } = {}) =>
  async () => {
    const db = pool(env);
    if (!db) return new Response('No database', { status: 503 });
    if (!env.MAIL_API_KEY) return new Response('No mail key', { status: 503 });
    let mailer;
    try {
      mailer = makeMailer({ apiKey: env.MAIL_API_KEY });
    } catch (e) {
      console.error(`Mail is not set up: ${e.message}`);
      return new Response('No mail provider', { status: 503 });
    }
    const result = await sendPending(db, mailer, now());
    if (result.failed > 0) console.error(`${result.failed} mail(s) in the outbox failed or were too old. Run npm run outbox to see why.`);
    return Response.json(result);
  };

export default sendMail();

export const config = { schedule: '*/5 * * * *' };
