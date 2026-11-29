// The login page (web/prijava.html) tells the server which language it is in when it asks for a mailed link. The page's
// own script runs here against a minimal stand-in for the document.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const script = readFileSync(new URL('../web/prijava.html', import.meta.url), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];

function open(pathname) {
  const sent = [];
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) {
      const on = {};
      elements.set(id, { id, on, value: 'ana@example.com', addEventListener: (type, fn) => { on[type] = fn; }, querySelector: () => null });
    }
    return elements.get(id);
  };
  vm.runInNewContext(script, {
    URLSearchParams,
    location: { pathname, hash: '' },
    history: {},
    document: { documentElement: {}, getElementById: element, querySelectorAll: () => [] },
    fetch: async (path, init) => {
      sent.push({ path, body: init.body ? JSON.parse(init.body) : undefined });
      return { status: path === '/api/me' ? 401 : 202, json: async () => ({}) };
    },
  });
  return { sent, submit: (id) => element(id).on.submit({ preventDefault() {} }) };
}

for (const [pathname, lang] of [['/prijava', 'hr'], ['/en/prijava', 'en']]) {
  test(`${pathname} asks for the signup and reset mails in ${lang}`, async () => {
    const page = open(pathname);
    await page.submit('email-form');
    await page.submit('forgot-form');
    assert.deepEqual(page.sent.filter((s) => s.path.endsWith('/link')), [
      { path: '/api/signup/link', body: { email: 'ana@example.com', lang } },
      { path: '/api/password/link', body: { email: 'ana@example.com', lang } },
    ]);
  });
}
