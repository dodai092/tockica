// Mail text for the outbox (plan 2026-12-02, Task 1). The provider adapter (createMailer) is written once the provider is chosen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMail } from '../server/mailer.js';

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
