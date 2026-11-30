// The two ways to test, so a small change does not cost ten minutes. Both read the current build (npm run build).
//   npm run test:quick                      every test that needs no browser, about a second
//   npm run test:browser -- booking-flow    only the named browser files, one at a time, with live output
// Run a browser file only when the change touches what happens in the browser: a client script, motion or layout.
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const read = (name) => readFileSync(`${root}/tests/${name}`, 'utf8');
const files = readdirSync(`${root}/tests`).filter((f) => f.endsWith('.test.mjs'));
const needsBrowser = (name) => read(name).includes("from 'playwright'");
const node = (args) => spawnSync(process.execPath, ['--test', ...args], { cwd: root, stdio: 'inherit' }).status ?? 1;

const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8' });
  } catch {
    return ''; // lsof exits with 1 when it finds nothing
  }
};

/** Preview servers started from this folder. The dev server and other folders' servers are not listed. */
const previews = () =>
  run('lsof', ['-nP', '-t', '-iTCP', '-sTCP:LISTEN'])
    .split('\n')
    .filter(Boolean)
    .filter((pid) => /astro\S* preview/.test(run('ps', ['-o', 'command=', '-p', pid])))
    .filter((pid) => run('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn']).split('\n').includes(`n${root}`))
    .map(Number);

const [mode, ...names] = process.argv.slice(2);

if (mode === 'quick') {
  process.exit(node(files.filter((f) => !needsBrowser(f)).map((f) => `tests/${f}`)));
}

const picked = names.map((n) => `${n.replace(/^tests\/|\.test\.mjs$/g, '')}.test.mjs`);
const bad = picked.filter((f) => !files.includes(f) || !needsBrowser(f));
if (mode !== 'browser' || !picked.length || bad.length) {
  console.error(`Name browser test files: ${files.filter(needsBrowser).join(' ').replaceAll('.test.mjs', '')}`);
  process.exit(1);
}
const stopsAll = picked.filter((f) => /preview['", ]+stop/.test(read(f)));
if (stopsAll.length) {
  console.error(`${stopsAll.join(', ')} runs "astro preview stop". Run a temporary copy without that line.`);
  process.exit(1);
}
// A preview left running holds the test's port, so the test would silently read an old build.
if (previews().length) {
  console.error(`A preview of this folder is already running (PID ${previews().join(', ')}). Stop it first.`);
  process.exit(1);
}

let failed = 0;
for (const file of picked) {
  console.log(`\n== ${file}`);
  failed += node(['--test-timeout=60000', '--test-reporter=spec', `tests/${file}`]) ? 1 : 0;
  for (const pid of previews()) process.kill(pid);
}
process.exit(failed ? 1 : 0);
