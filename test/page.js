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
  Object.assign(env, options);
  const result = spawnSync(electron, [root, ...flags], { cwd: root, env, windowsHide: true, timeout: 30000, encoding: 'utf8' });
  if (result.error) throw new Error(result.stderr || result.error.message, { cause: result.error });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stderr.includes('offscreen: a window reached the screen'), result.stderr);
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
