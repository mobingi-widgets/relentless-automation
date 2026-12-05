'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const electron = process.env.RELENTLESS_ELECTRON || require('electron');

const baseline = path.join(root, '..', 'mangho-scanner', 'src', 'shared');
const shared = path.join(root, 'src', 'shared');
if (fs.existsSync(baseline)) {
  const files = fs.readdirSync(shared).sort();
  assert.deepEqual(files, fs.readdirSync(baseline).sort());
  for (const file of files) assert.ok(fs.readFileSync(path.join(shared, file)).equals(fs.readFileSync(path.join(baseline, file))), file);
}

// devmark (marks any window a dev run opens): MOBINGI_DEVMARK = the path of the script (MOBINGI_DEVMARK_TEXT its label).
// A value that is not a file stops here, once - not every run at its --require.
const marker = process.env.MOBINGI_DEVMARK || null;
if (marker && !fs.existsSync(marker)) throw new Error(`MOBINGI_DEVMARK는 devmark.js의 경로여야 합니다 (없는 파일: ${marker}) - 안내 글은 MOBINGI_DEVMARK_TEXT`);

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'relentless-page-'));
const output = path.join(root, 'artifacts', 'page');
fs.mkdirSync(output, { recursive: true });
function run(name, options, flags = []) {
  const folder = path.join(storage, name);
  fs.mkdirSync(folder);
  const env = { ...process.env, RELENTLESS_PAGE_TEST: folder, RELENTLESS_CAPTURE: output };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NOTICE_AUTO;
  delete env.NOTICE_SHOT;
  if (marker) {
    env.NODE_OPTIONS = `${env.NODE_OPTIONS || ''} --require "${marker.replace(/\\/g, '/')}"`.trim();
    env.DEV_MARK = process.env.MOBINGI_DEVMARK_TEXT || 'npm test · relentless-automation (화면 밖)';
  }
  Object.assign(env, options);
  const started = Date.now();
  const result = spawnSync(electron, [root, ...flags], { cwd: root, env, windowsHide: true, timeout: 60000, encoding: 'utf8' });
  // a failure says which run, how it ended and what it printed (12-05: one run in 8 failed with nothing to go on)
  const why = () => [`page run '${name}': status ${result.status} · signal ${result.signal} · ${Date.now() - started} ms` +
    (result.error ? ` · ${result.error.code || result.error.message}` : ''),
    `stdout: ${(result.stdout || '').slice(-2000)}`, `stderr: ${(result.stderr || '').slice(-4000)}`].join('\n');
  if (result.error) throw new Error(why(), { cause: result.error });
  assert.equal(result.status, 0, why());
  assert.ok(!result.stderr.includes('offscreen: a window reached the screen'), why());
  if (fs.existsSync(path.join(folder, 'overlay.json')) || options.NOTICE_AUTO) {
    // the accepted runs end by writing 'passed': say what was there when it is missing
    if (!fs.existsSync(path.join(folder, 'passed'))) assert.fail(`${why()}\nfiles: ${fs.readdirSync(folder).join(', ')}`);
  }
  return folder;
}

try {
  const declined = run('declined', { NOTICE_SHOT: path.join(output, 'notice.png') });
  assert.ok(fs.existsSync(path.join(output, 'notice.png')));
  assert.ok(!fs.existsSync(path.join(declined, 'overlay.json')));
  const accepted = run('accepted', { NOTICE_AUTO: 'yes' });
  assert.ok(fs.existsSync(path.join(accepted, 'passed')));
  const devCapture = path.join(output, 'dev-preview');
  fs.mkdirSync(devCapture, { recursive: true });
  const preview = run('dev-preview', { NOTICE_AUTO: 'yes', RELENTLESS_CAPTURE: devCapture }, ['--dev-preview']);
  assert.ok(fs.existsSync(path.join(preview, 'passed')));
  console.log('Offscreen page checks passed.', output);
} finally {
  fs.rmSync(storage, { recursive: true, force: true });
}
