// Dunia, 2026-11-30: wherever the text said "trening", it says "događaj": the staff pages and the mails the app sends.
// Addresses such as /moji-treninzi.html stay. osoblje-prijava.html is not in the list yet (reception work in progress).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const FILES = [
  '../web/osoblje.html',
  '../web/moji-treninzi.html',
  ...['mails', 'reminders', 'booking', 'admin'].map((name) => `../../prototype/src/${name}.js`),
];

for (const file of FILES) {
  test(`${file} says događaj, not trening`, async () => {
    const left = (await readFile(new URL(file, import.meta.url), 'utf8'))
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\/\*|\*|<!--)/.test(line))
      .filter((line) => /(?<![/\w-])tren(ing|inz)/i.test(line));
    assert.deepEqual(left, []);
  });
}
