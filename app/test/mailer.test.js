// Mail text for the outbox and the SMTP sender (plan 2026-12-02, Task 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { renderMail, createMailer, MailError } from '../server/mailer.js';

test('renderMail escapes html in the body and the label', () => {
  const { html } = renderMail({ body: 'Bok <b>Ana</b> & "co" \'x\'', actionLabel: '<i>Otkaži</i>', actionUrl: 'https://tockicanai.hr/moj-racun' });
  assert.ok(html.includes('Bok &lt;b&gt;Ana&lt;/b&gt; &amp; &quot;co&quot; &#39;x&#39;'), html);
  assert.ok(html.includes('&lt;i&gt;Otkaži&lt;/i&gt;'), html);
  assert.ok(!/<b>|<i>/.test(html), html);
});

test('a url with a quote cannot leave the href attribute', () => {
  const { html } = renderMail({ body: 'x', actionLabel: 'Otkaži', actionUrl: 'https://tockicanai.hr/"onmouseover="alert(1)' });
  assert.ok(!html.includes('"onmouseover='), html);
});

test('blank lines become paragraphs and single newlines br', () => {
  const { text, html } = renderMail({ body: 'Bok Ana,\n\nrezervirano: Riders Room.\nBicikl 4.\n\nTočkica na i' });
  assert.equal(text, 'Bok Ana,\n\nrezervirano: Riders Room.\nBicikl 4.\n\nTočkica na i');
  assert.equal(html.match(/<p[ >]/g).length, 3);
  assert.ok(html.includes('rezervirano: Riders Room.<br>Bicikl 4.'), html);
});

test('the action shows in the text and as a button in the html', () => {
  const { text, html } = renderMail({ body: 'Bok', actionLabel: 'Otkaži rezervaciju', actionUrl: 'https://tockicanai.hr/moj-racun' });
  assert.ok(text.endsWith('\n\nOtkaži rezervaciju: https://tockicanai.hr/moj-racun'), text);
  assert.match(html, /<a href="https:\/\/tockicanai\.hr\/moj-racun"[^>]*>Otkaži rezervaciju<\/a>/);
  assert.ok(!/#d71920|rgb\(215/i.test(html), 'no red');
});

test('an action url that is not https is left out and the mail is still rendered', () => {
  for (const actionUrl of ['http://localhost/moj-racun', 'javascript:alert(1)', '']) {
    const { text, html } = renderMail({ body: 'Bok', actionLabel: 'Otkaži', actionUrl });
    assert.equal(text, 'Bok', actionUrl);
    assert.ok(html.includes('Bok') && !html.includes('<a '), actionUrl);
  }
  assert.equal(renderMail({ body: 'Bok' }).text, 'Bok');
});

// The sender over SMTP (Antun, 2026-12-02: plain SMTP, so any provider's relay works). A fake transport stands in for nodemailer.
const SMTP = { host: 'smtp.example.test', user: 'u', password: 'pw-secret-9' };
const smtpError = (props, message = 'x') => Object.assign(new Error(message), props);
const withTransport = (sendMail) => createMailer({ ...SMTP, transport: { sendMail } });
const kindOf = async (error) => {
  try {
    await withTransport(async () => { throw error; }).send({ from: 'info@tockicanai.hr', to: 'a@x.test', subject: 's', text: 't', html: 'h' });
  } catch (e) {
    assert.ok(e instanceof MailError, String(e));
    return e;
  }
  assert.fail('expected a MailError');
};

test('send gives the sender its name and address, the recipient, subject and both bodies, and returns the message id', async () => {
  const seen = [];
  const mailer = withTransport(async (mail) => (seen.push(mail), { messageId: '<abc@x>' }));
  const out = await mailer.send({ from: 'info@tockicanai.hr', to: 'ana@x.test', subject: 'Rezervirano', text: 'T', html: '<p>H</p>' });
  assert.deepEqual(out, { id: '<abc@x>' });
  assert.deepEqual(seen, [{ from: { name: 'Točkica na i', address: 'info@tockicanai.hr' }, to: 'ana@x.test', subject: 'Rezervirano', text: 'T', html: '<p>H</p>' }]);
});

test('only a refused recipient or an address nodemailer cannot use is rejected for good', async () => {
  for (const props of [{ responseCode: 550 }, { responseCode: 551 }, { responseCode: 553, code: 'EENVELOPE' }, { code: 'EENVELOPE' }]) {
    assert.equal((await kindOf(smtpError(props))).kind, 'rejected', JSON.stringify(props));
  }
});

test('anything else waits for a retry: a busy server, a quota, a bad login, a lost connection, a surprise', async () => {
  const cases = [{ responseCode: 421 }, { responseCode: 451 }, { responseCode: 452, code: 'EENVELOPE' }, { responseCode: 451, code: 'EENVELOPE' }, { responseCode: 554 }, { responseCode: 535, code: 'EAUTH' }, { code: 'ETIMEDOUT' }, { code: 'ECONNECTION' }, { code: 'ESOCKET' }, {}];
  for (const props of cases) assert.equal((await kindOf(smtpError(props))).kind, 'unavailable', JSON.stringify(props));
  assert.equal((await kindOf(new TypeError('bug'))).kind, 'unavailable');
});

test('the error says what the server answered and never contains the password', async () => {
  const e = await kindOf(smtpError({ responseCode: 535, code: 'EAUTH', response: '535 Authentication failed' }, `Invalid login for u:${SMTP.password}`));
  assert.match(e.message, /535 Authentication failed/);
  assert.ok(!e.message.includes(SMTP.password));
  assert.ok(!(await kindOf(smtpError({ code: 'ECONNECTION' }, `connect failed ${SMTP.password}`))).message.includes(SMTP.password));
});

test('without a transport it builds an SMTP one, and closing it before any send is harmless', () => {
  const mailer = createMailer(SMTP);
  assert.equal(typeof mailer.send, 'function');
  mailer.close();
});

// The real nodemailer against a minimal SMTP server on this computer, so the transport settings and the error shapes
// the mapping depends on are the real ones. Plain text on 127.0.0.1, nothing leaves the machine.
function fakeSmtp(rcptAnswer = '250 ok') {
  const received = [];
  const server = net.createServer((sock) => {
    let buf = '';
    let inData = false;
    let mail = {};
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk;
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          mail.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          received.push(mail);
          mail = {};
          sock.write('250 queued\r\n');
          continue;
        }
        const eol = buf.indexOf('\r\n');
        if (eol < 0) return;
        const line = buf.slice(0, eol);
        buf = buf.slice(eol + 2);
        const cmd = line.split(' ')[0].toUpperCase();
        if (cmd === 'EHLO') sock.write('250-fake\r\n250 AUTH PLAIN\r\n');
        else if (cmd === 'AUTH') ((mail.auth = line), sock.write('235 ok\r\n'));
        else if (cmd === 'MAIL') ((mail.from = line), sock.write('250 ok\r\n'));
        else if (cmd === 'RCPT') sock.write(`${rcptAnswer}\r\n`);
        else if (cmd === 'DATA') ((inData = true), sock.write('354 go\r\n'));
        else if (cmd === 'QUIT') (sock.write('221 bye\r\n'), sock.end());
        else sock.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, received, port: server.address().port })));
}
const mailFor = { from: 'info@tockicanai.hr', to: 'ana@x.test', subject: 'Rezervirano', text: 'Bok Ana', html: '<p>Bok Ana</p>' };
const smtpFor = (port) => createMailer({ host: '127.0.0.1', port, user: 'user-1', password: 'pw-secret-9', requireTLS: false });

test('against a real SMTP conversation: logs in, and delivers the mail with both bodies', async () => {
  const { server, received, port } = await fakeSmtp();
  const mailer = smtpFor(port);
  try {
    const out = await mailer.send(mailFor);
    assert.match(out.id, /@/);
    assert.equal(received.length, 1);
    assert.match(received[0].from, /info@tockicanai\.hr/);
    assert.ok(received[0].auth.startsWith('AUTH PLAIN '));
    assert.match(Buffer.from(received[0].auth.slice(11), 'base64').toString(), /user-1.*pw-secret-9/s);
    assert.match(received[0].data, /Subject: Rezervirano/);
    assert.match(received[0].data, /multipart\/alternative/);
  } finally {
    mailer.close();
    server.close();
  }
});

test('against a real SMTP conversation: a refused recipient is rejected, a busy server and a closed port are not', async () => {
  const cases = [['550 no such mailbox', 'rejected'], ['451 try again later', 'unavailable'], ['452 too many recipients', 'unavailable']];
  for (const [answer, kind] of cases) {
    const { server, port } = await fakeSmtp(answer);
    const mailer = smtpFor(port);
    try {
      await assert.rejects(mailer.send(mailFor), (e) => e instanceof MailError && e.kind === kind && e.message.includes(answer.slice(0, 3)) && !e.message.includes('pw-secret-9'), answer);
    } finally {
      mailer.close();
      server.close();
    }
  }
  const { server, port } = await fakeSmtp();
  await new Promise((r) => server.close(r));
  const mailer = smtpFor(port);
  try {
    await assert.rejects(mailer.send(mailFor), (e) => e instanceof MailError && e.kind === 'unavailable' && !e.message.includes('pw-secret-9'));
  } finally {
    mailer.close();
  }
});

test('by default the password is never sent in clear text: a server that offers no STARTTLS gets no login', async () => {
  const { server, received, port } = await fakeSmtp();
  const mailer = createMailer({ host: '127.0.0.1', port, user: 'user-1', password: 'pw-secret-9' });
  try {
    await assert.rejects(mailer.send(mailFor), (e) => e instanceof MailError && e.kind === 'unavailable' && !e.message.includes('pw-secret-9'));
    assert.equal(received.length, 0);
  } finally {
    mailer.close();
    server.close();
  }
});
