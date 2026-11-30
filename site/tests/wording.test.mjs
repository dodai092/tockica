// Dunia, 2026-11-30: wherever the copy said "trening", it says "događaj". These phrases keep the word on purpose.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const KEPT = [
  'strength treninga',
  'je li ovo trening ili izlazak',
  'grupnih treninga', // Sculpt Room: the trainers' own sessions
  'konceptom treninga',
  // The question about 10 December is about the old studio's classes.
  'neiskorišteni treninzi',
  'neiskorišteni trening',
  'spin treninzima',
];

for (const file of ['i18n/copy/hr.ts', 'data/faq.ts', 'data/legal.ts', 'data/instructors.ts']) {
  test(`${file} says događaj, not trening`, async () => {
    const left = (await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8'))
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .map((line) => KEPT.reduce((rest, phrase) => rest.replaceAll(phrase, ''), line))
      .filter((line) => /tren(ing|inz)/i.test(line));
    assert.deepEqual(left, []);
  });
}
