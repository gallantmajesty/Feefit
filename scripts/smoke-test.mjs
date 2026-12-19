// Smoke test: verifies files, demo-centre data integrity, and that the
// dev server serves landing + studio. Run with: npm test
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
}

for (const f of ['index.html', 'styles.css', 'app.js', 'demo-centres.js', 'studio.html', 'studio.css', 'studio.js', 'package.json', 'README.md', 'AI_LOG.md', 'DEMO_SCRIPT.md']) {
  const ok = await readFile(path.join(root, f), 'utf8').then(() => true, () => false);
  check(`file exists: ${f}`, ok);
}

const demoSrc = await readFile(path.join(root, 'demo-centres.js'), 'utf8').catch(() => '');
globalThis.window = {};
if (demoSrc) new Function(demoSrc)();
const demo = globalThis.window.FEETFIT_DEMO;
check('demo-centres.js defines FEETFIT_DEMO', !!demo);
if (demo) {
  const ids = Object.keys(demo.cities || {});
  check('three demo cities', ids.length === 3, ids.join(', '));
  for (const id of ids) {
    const c = demo.cities[id];
    const ok = Array.isArray(c.centres) && c.centres.length >= 8 &&
      c.centres.every((x) => x.name && Number.isFinite(x.lat) && Number.isFinite(x.lon) && Number.isFinite(x.distanceKm));
    check(`${id}: >=8 centres with name/coords/distance`, ok, `${c.centres ? c.centres.length : 0} centres`);
    // honesty guard: no fee/rating fields may ever ship in demo data
    const noFees = c.centres.every((x) => !('fee' in x) && !('fees' in x) && !('rating' in x));
    check(`${id}: no invented fee/rating fields`, noFees);
  }
}

const port = 5198;
const child = spawn(process.execPath, [path.join(root, 'scripts', 'serve.mjs')], {
  env: { ...process.env, PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
try {
  const up = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 8000);
    child.stdout.on('data', (d) => { if (String(d).includes('FeeFit')) { clearTimeout(t); resolve(true); } });
    child.on('exit', () => { clearTimeout(t); resolve(false); });
  });
  check('dev server starts', up);
  if (up) {
    for (const p of ['/', '/studio', '/styles.css', '/app.js', '/demo-centres.js', '/studio.html', '/studio.css', '/studio.js', '/fonts/shine-typewriter.ttf', '/fonts/moms-typewriter.ttf', '/logo-mark.png', '/favicon.png']) {
      const res = await fetch(`http://localhost:${port}${p}`);
      const body = await res.text();
      check(`GET ${p} -> 200`, res.ok && body.length > 100, `${body.length} bytes`);
    }
    const landing = await (await fetch(`http://localhost:${port}/`)).text();
    check('landing links to /studio (no .html URLs)', /href="studio"/.test(landing) && !/href="[^"]+\.html"/.test(landing));
    const studio = await (await fetch(`http://localhost:${port}/studio`)).text();
    check('studio loads demo data before studio.js',
      studio.indexOf('demo-centres.js') > -1 && studio.indexOf('demo-centres.js') < studio.indexOf('studio.js'));
    const blockedStatus = await new Promise((resolve) => {
      const req = http.request({ host: 'localhost', port, path: '/..%2f..%2fpackage.json', method: 'GET' }, (res) => {
        res.resume(); res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', () => resolve(0)); req.end();
    });
    check('path traversal blocked', blockedStatus === 403 || blockedStatus === 404, `status ${blockedStatus}`);
  }
} finally {
  child.kill();
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
