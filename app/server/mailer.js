// What a booking mail looks like on its way out (plan 2026-12-02): the text from the rules, as plain text and as html.
// The provider adapter, createMailer, lives here too once the provider is chosen.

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
 * The adapter for the chosen mail provider. Not written yet: Antun has not chosen between a provider's web API and
 * plain SMTP. Until then, asking for a mailer fails, and the outbox keeps its mail.
 */
export function createMailer() {
  throw new Error('No mail provider chosen yet');
}
