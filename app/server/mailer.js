// What a booking mail looks like on its way out (plan 2026-12-02): the text from the rules, as plain text and as html,
// and the sender that puts it on the wire.
import nodemailer from 'nodemailer';

/** The provider refused the mail for good ('rejected') or could not be reached right now ('unavailable'). */
export class MailError extends Error {
  constructor(kind, message) {
    super(message ?? kind);
    this.kind = kind;
  }
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESCAPES[c]);

const SLATE = 'rgb(35 42 53)'; // site/src/brand.ts accent
const BUTTON = `display:inline-block;padding:12px 20px;border-radius:8px;background:${SLATE};color:#ffffff;text-decoration:none;font-weight:bold`;

/**
 * { text, html } for one outbox row. Names and other text from the rules are escaped, so nothing in them can become
 * markup. A button url that is not https is left out of both: a mail without a button is better than a bad link.
 */
export function renderMail({ body, actionLabel, actionUrl }) {
  const link = typeof actionUrl === 'string' && actionUrl.startsWith('https://') && actionLabel ? { url: actionUrl, label: actionLabel } : null;
  const text = link ? `${body}\n\n${link.label}: ${link.url}` : body;
  const paragraphs = String(body)
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 16px">${escapeHtml(p).replaceAll('\n', '<br>')}</p>`)
    .join('');
  const button = link ? `<p style="margin:24px 0"><a href="${escapeHtml(link.url)}" style="${BUTTON}">${escapeHtml(link.label)}</a></p>` : '';
  const html = `<!doctype html><html lang="hr"><body style="margin:0;padding:24px;font:16px/1.5 Arial,sans-serif;color:${SLATE}">${paragraphs}${button}</body></html>`;
  return { text, html };
}

/**
 * Sends over SMTP (Antun, 2026-12-02): any provider's relay works with the same settings, and Supabase's login mail uses
 * the same host, user and password. Without TLS nothing is sent, not even the login. One connection is reused for the whole sweep, so close() it afterwards.
 * `transport` is for tests, it replaces nodemailer.
 */
export function createMailer({ host, port = 587, user, password, senderName = 'Točkica na i', requireTLS = Number(port) !== 465, transport }) {
  const smtp =
    transport ??
    nodemailer.createTransport({
      host,
      port: Number(port),
      secure: Number(port) === 465,
      requireTLS, // the login is never sent before the connection is encrypted
      auth: { user, pass: password },
      pool: true,
      maxConnections: 1,
      connectionTimeout: 6000,
      greetingTimeout: 6000,
      socketTimeout: 6000,
    });
  return {
    async send({ from, to, subject, text, html }) {
      try {
        const info = await smtp.sendMail({ from: { name: senderName, address: from }, to, subject, text, html });
        return { id: info.messageId };
      } catch (e) {
        throw asMailError(e);
      }
    },
    close: () => smtp.close?.(),
  };
}

// Only a refused recipient is final: the server says 550, 551 or 553, or nodemailer itself cannot use the address and
// there was no server answer. nodemailer marks every recipient failure EENVELOPE, also a temporary 451, so the code
// alone says nothing. A busy server, a quota, a bad login and a lost connection are not the mail's fault: it waits for
// another try. The text is what the server answered, never nodemailer's own message, which can carry login details.
function asMailError(e) {
  const code = e?.responseCode;
  const rejected = [550, 551, 553].includes(code) || (e?.code === 'EENVELOPE' && code === undefined);
  const said = e?.response ?? ([code, e?.code].filter(Boolean).join(' ') || 'no answer');
  return new MailError(rejected ? 'rejected' : 'unavailable', `SMTP ${said}`.replace(/\s+/g, ' ').slice(0, 300));
}
