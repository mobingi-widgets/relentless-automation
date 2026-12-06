// 커넥터 위치 지정… (user 12-06): main.js read as text (it needs Electron) - the picked path handed to findcli.js at start
// and after a pick, the 30 s 'not found' forgotten when the game window appears, the ☰ items and words; and the run's
// end carrying "not found" (noexe) from the connector to main.js.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawnWorker } = require('../src/runner/worker');
const connector = require('../src/runner/connector');

const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

test('the picked path reaches findcli.js at start and after a pick', () => {
  assert.equal((main.match(/cli\.setChosen\(\(\) => cfg\.cliPath \|\| null\)/g) || []).length, 2);
  // the 커넥터 위치 card (shared/clicard.js, user 12-07): its set() keeps the pick (null = 자동 감지 found it)
  assert.match(main, /require\('\.\/shared\/clicard'\)\.create\(\{ get: \(\) => cfg\.cliPath \|\| null,/);
  assert.match(main, /set: \(file\) => \{ saveCfg\(\{ cliPath: file \|\| null \}\); cli\.setChosen/);
  assert.match(main, /cliCard\?\.keepTop\(\)/);
});

test('the game window appearing forgets a "not found"', () => {
  const at = main.indexOf('if (next.found && !game.found) cli.forget();');
  assert.ok(at > 0 && at < main.indexOf('game = next;', at));
});

test('☰: the item always, the warning line after a run that ended on no connector', () => {
  assert.match(main, /\{ id: 'cli-pick', type: 'item', label: '커넥터 위치 지정…', tip: cli\.shownPath\(cfg\.cliPath\) \? `지정: \$\{cli\.shownPath\(cfg\.cliPath\)\}` : '' \}/);
  assert.match(main, /const r = host \? await host\.pick\(\) : await connectorCard\(\)\.open\(\);/);       // inside mobingi-addon: the host's card
  assert.match(main, /cliMissing \? \[\{ id: 'cli-pick', type: 'item', label: '⚠ AI 커넥터를 찾지 못했습니다', tip: '눌러서 커넥터 위치 지정', warn: true \}\]/);
  assert.match(main, /cliMissing = info\.noexe === true;/);
  assert.match(main, /if \(id === 'cli-pick'\) setImmediate\(\(\) => void pickCli\(\)\);/);
});

test('a run whose connector is not found ends with noexe (the plan\'s first read)', async () => {
  const api = connector.create({ locate: async () => 'MabinogiMobile_CLI.exe', searched: () => '찾아본 곳: PATH',
    execFileImpl: (exe, argv, options, cb) => { setImmediate(() => cb(Object.assign(new Error('spawn'), { code: 'ENOENT' }))); } });
  const child = spawnWorker({ api });
  const lines = [];
  child.stdout.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean).map((l) => JSON.parse(l))));
  const closed = new Promise((resolve) => EventEmitter.prototype.once.call(child, 'close', resolve));
  child.stdin.write(`${JSON.stringify({ goals: [{ type: 'stockpile', item: 'steel', quantity: 10, options: [] }], budget: 10 })}\n`);
  await closed;
  const end = lines.find((l) => l.state === 'ended');
  assert.equal(end.noexe, true);
  assert.equal(end.text, 'AI 커넥터를 찾지 못했습니다 · 우클릭 → 커넥터 위치 지정…');
  assert.equal(end.detail, '찾아본 곳: PATH');
});
