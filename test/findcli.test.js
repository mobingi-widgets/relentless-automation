// shared/findcli.js (user 12-06): where MabinogiMobile_CLI.exe is, step by step, with a stand-in registry / process read
// and a stand-in file check - nothing real is read; detect() (the 커넥터 위치 card's 자동 감지, 12-07). The same test file in
// every program that has the card (test/ or test/unit/).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const up = fs.existsSync(path.join(__dirname, '..', 'src', 'shared', 'findcli.js')) ? '..' : path.join('..', '..');
const { createLocator, exeIn, query, pick, isCli, masked, hostCli, shownPath, SCRIPT, ROOTS, EXE, DEFAULT_EXES } = require(path.join(__dirname, up, 'src', 'shared', 'findcli.js'));

const EMPTY = { named: [], listed: [], processes: [] };
const REG = 'G:\\Games\\MabinogiMobile';
const RUNNING = 'H:\\Somewhere\\Mabi';
const PICKED = 'P:\\Mine\\MabinogiMobile_CLI.exe';
// a locator over a made-up machine: files = the exes that exist, reads = the registry / process answer
function machine({ files = [], read = EMPTY, env = {}, clock = { t: 0 }, chosen } = {}) {
  const have = new Set(files);
  const counted = { reads: 0 };
  const locator = createLocator({ env, exists: (p) => have.has(p), read: async () => { counted.reads += 1; return read; }, now: () => clock.t,
    ...(chosen ? { chosen } : {}) });
  return { locator, have, counted, clock };
}

test('2. the path the user picked: after MOBINGI_CLI, before the registry (no read); gone or not the CLI: passed by', async () => {
  const m = machine({ files: [PICKED, exeIn(REG)], read: { ...EMPTY, named: [REG] }, chosen: () => PICKED });
  assert.equal(await m.locator.locate(), PICKED);
  assert.equal(m.counted.reads, 0);
  const env = machine({ env: { MOBINGI_CLI: 'X:\\cli.exe' }, files: ['X:\\cli.exe', PICKED], chosen: () => PICKED });
  assert.equal(await env.locator.locate(), 'X:\\cli.exe');
  const gone = machine({ files: [exeIn(REG)], read: { ...EMPTY, named: [REG] }, chosen: () => PICKED });
  assert.equal(await gone.locator.locate(), exeIn(REG));
  const other = machine({ files: ['P:\\Mine\\notepad.exe', exeIn(REG)], read: { ...EMPTY, named: [REG] }, chosen: () => 'P:\\Mine\\notepad.exe' });
  assert.equal(await other.locator.locate(), exeIn(REG));
});

test('a new pick drops what was found; the game window appearing (forget) looks again at once', async () => {
  const m = machine({ files: [exeIn(REG), PICKED], read: { ...EMPTY, named: [REG] } });
  assert.equal(await m.locator.locate(), exeIn(REG));
  m.locator.setChosen(() => PICKED);
  assert.equal(await m.locator.locate(), PICKED);
  const late = machine();                                     // started before the game: nothing yet
  assert.equal(await late.locator.locate(), EXE);
  late.have.add(DEFAULT_EXES[0]);
  assert.equal(await late.locator.locate(), EXE);             // (within 30 s: not looked again)
  late.locator.forget();
  assert.equal(await late.locator.locate(), DEFAULT_EXES[0]);
  assert.equal(late.counted.reads, 2);
});

test('the Nexon launcher\'s folder on C: - F:, after Program Files (x86)', async () => {
  assert.deepEqual(DEFAULT_EXES.map((p) => p.slice(0, 3) + p.split('\\')[1]), ['C:\\Program Files (x86)', 'D:\\Program Files (x86)',
    'E:\\Program Files (x86)', 'F:\\Program Files (x86)', 'C:\\Nexon', 'D:\\Nexon', 'E:\\Nexon', 'F:\\Nexon']);
  const m = machine({ files: ['C:\\Nexon\\MabinogiMobile\\MabinogiMobile_CLI.exe'] });
  assert.equal(await m.locator.locate(), 'C:\\Nexon\\MabinogiMobile\\MabinogiMobile_CLI.exe');
});

test('the log line leaves a user folder\'s name out; a picked path that is gone is named', async () => {
  assert.equal(masked('C:\\Users\\someone\\Games\\MabinogiMobile_CLI.exe'), 'C:\\Users\\…\\Games\\MabinogiMobile_CLI.exe');
  const m = machine({ chosen: () => 'C:\\Users\\someone\\MabinogiMobile_CLI.exe' });
  await m.locator.locate();
  assert.match(m.locator.searched(), /^찾아본 곳: 지정한 경로 C:\\Users\\…\\MabinogiMobile_CLI\.exe · 레지스트리 없음/);
});

test('커넥터 위치 지정…: only MabinogiMobile_CLI.exe is taken; cancel is nothing', async () => {
  const dialog = (answer) => ({ asked: null, async showOpenDialog(...a) { this.asked = a.at(-1); return answer; } });
  const ok = dialog({ canceled: false, filePaths: ['Z:\\any\\mabinogimobile_cli.EXE'] });
  assert.deepEqual(await pick(ok, null), { path: 'Z:\\any\\mabinogimobile_cli.EXE' });
  assert.equal(ok.asked.title, 'MabinogiMobile_CLI.exe 선택');
  assert.deepEqual(ok.asked.filters, [{ name: 'MabinogiMobile_CLI.exe', extensions: ['exe'] }]);
  assert.deepEqual(await pick(dialog({ canceled: false, filePaths: ['Z:\\any\\MabinogiMobile.exe'] }), null), { wrong: 'MabinogiMobile.exe' });
  assert.equal(await pick(dialog({ canceled: true, filePaths: [] }), null), null);
  assert.ok(isCli('a\\MabinogiMobile_CLI.exe') && !isCli('') && !isCli(null) && !isCli('a\\MabinogiMobile_CLI.exe.bak'));
});

test('1. MOBINGI_CLI first (no registry read); one that is gone is passed by', async () => {
  const m = machine({ env: { MOBINGI_CLI: 'X:\\cli.exe' }, files: ['X:\\cli.exe', exeIn(REG)], read: { ...EMPTY, named: [REG] } });
  assert.equal(await m.locator.locate(), 'X:\\cli.exe');
  assert.equal(m.counted.reads, 0);
  const gone = machine({ env: { MOBINGI_CLI: 'X:\\gone.exe' }, files: [exeIn(REG)], read: { ...EMPTY, named: [REG] } });
  assert.equal(await gone.locator.locate(), exeIn(REG));
});

test('2. the registry install folder (the MabinogiM key, then an entry named 마비노기 모바일), before the defaults', async () => {
  const named = machine({ files: [exeIn(REG), DEFAULT_EXES[0]], read: { ...EMPTY, named: [REG] } });
  assert.equal(await named.locator.locate(), 'G:\\Games\\MabinogiMobile\\MabinogiMobile_CLI.exe');
  const listed = machine({ files: [exeIn('K:\\M')], read: { ...EMPTY, named: ['J:\\empty'], listed: ['"K:\\M\\"'] } });
  assert.equal(await listed.locator.locate(), 'K:\\M\\MabinogiMobile_CLI.exe');      // quotes and a trailing \ are fine
});

test('3. a running game\'s folder, when the registry has nothing that holds the exe', async () => {
  const m = machine({ files: [exeIn(RUNNING)], read: { ...EMPTY, named: ['J:\\empty'], processes: [`${RUNNING}\\MabinogiMobile.exe`] } });
  assert.equal(await m.locator.locate(), 'H:\\Somewhere\\Mabi\\MabinogiMobile_CLI.exe');
});

test('4. Program Files (x86)\\MabinogiMobile on C: - F:, then 5. PATH with where it looked', async () => {
  const d = machine({ files: [DEFAULT_EXES[3]] });
  assert.equal(await d.locator.locate(), 'F:\\Program Files (x86)\\MabinogiMobile\\MabinogiMobile_CLI.exe');
  const none = machine({ env: { MOBINGI_CLI: 'X:\\gone.exe' }, read: { ...EMPTY, named: [REG], processes: [`${RUNNING}\\MabinogiMobile.exe`] } });
  assert.equal(await none.locator.locate(), EXE);
  assert.equal(none.locator.searched(), '찾아본 곳: MOBINGI_CLI X:\\gone.exe · G:\\Games\\MabinogiMobile\\MabinogiMobile_CLI.exe · ' +
    'H:\\Somewhere\\Mabi\\MabinogiMobile_CLI.exe · C: ~ F: 기본 위치 · PATH');
  const bare = machine();
  await bare.locator.locate();
  assert.equal(bare.locator.searched(), '찾아본 곳: 레지스트리 없음 · 실행 중인 게임 없음 · C: ~ F: 기본 위치 · PATH');
});

test('a path found is kept (one read); looked for again only once it is gone', async () => {
  const m = machine({ files: [exeIn(REG)], read: { ...EMPTY, named: [REG] } });
  await Promise.all([m.locator.locate(), m.locator.locate(), m.locator.locate()]);
  await m.locator.locate();
  assert.equal(m.counted.reads, 1);
  m.have.delete(exeIn(REG));
  m.have.add(DEFAULT_EXES[2]);
  assert.equal(await m.locator.locate(), DEFAULT_EXES[2]);
  assert.equal(m.counted.reads, 2);
});

test('nothing found: not searched again within 30 s, then again (the game may have been installed or started)', async () => {
  const m = machine();
  assert.equal(await m.locator.locate(), EXE);
  m.clock.t = 29 * 1000;
  assert.equal(await m.locator.locate(), EXE);
  assert.equal(m.counted.reads, 1);
  m.have.add(exeIn(RUNNING));
  m.clock.t = 31 * 1000;
  const later = await createLocator({ env: {}, exists: (p) => m.have.has(p), now: () => m.clock.t,
    read: async () => ({ ...EMPTY, processes: [`${RUNNING}\\MabinogiMobile.exe`] }) }).locate();
  assert.equal(later, exeIn(RUNNING));
  assert.equal(await m.locator.locate(), EXE);       // (its read still says nothing - but it did read again)
  assert.equal(m.counted.reads, 2);
});

test('inside mobingi-addon: the host\'s path, read at every search (a change drops what was kept); the app\'s own not used', async () => {
  const HOSTED = 'Q:/Host/MabinogiMobile_CLI.exe';
  let hostAt = HOSTED;
  const cliHook = { path: () => hostAt, pick: async () => ({ picked: false, path: null }) };
  let inHost = true;
  const have = new Set([HOSTED, PICKED, 'R:/Other/MabinogiMobile_CLI.exe']);
  const locator = createLocator({ env: {}, exists: (p) => have.has(p), read: async () => EMPTY, now: () => 0,
    chosen: () => PICKED, host: () => (inHost ? cliHook : null) });
  assert.equal(await locator.locate(), HOSTED);
  hostAt = 'R:/Other/MabinogiMobile_CLI.exe';
  assert.equal(await locator.locate(), 'R:/Other/MabinogiMobile_CLI.exe');
  hostAt = null;                                                          // nothing set in the host: not the app's own
  assert.equal(await locator.locate(), EXE);
  assert.match(locator.searched(), /^찾아본 곳: 레지스트리 없음/);
  hostAt = 'Q:/Gone/MabinogiMobile_CLI.exe';                              // set, then gone: named, quietly passed
  await locator.locate();
  assert.match(locator.searched(), /^찾아본 곳: 호스트에서 지정한 경로 Q:\/Gone\/MabinogiMobile_CLI\.exe · /);
  inHost = false;                                                         // standalone again: the app's own
  assert.equal(await locator.locate(), PICKED);
});

test('the host hook: contract 1 with path and pick only; the path the menu shows', () => {
  const cliHook = { path: () => 'Q:/H/MabinogiMobile_CLI.exe', pick: async () => ({ picked: false }) };
  assert.equal(hostCli({}), null);
  assert.equal(hostCli({ __mobingiHost: { contract: 2, cli: cliHook } }), null);
  assert.equal(hostCli({ __mobingiHost: { contract: 1, cli: { path: () => null } } }), null);
  assert.equal(hostCli({ __mobingiHost: { contract: 1, cli: cliHook } }), cliHook);
  assert.equal(shownPath('P:/own.exe', {}), 'P:/own.exe');
  assert.equal(shownPath(null, {}), null);
  assert.equal(shownPath('P:/own.exe', { __mobingiHost: { contract: 1, cli: cliHook } }), 'Q:/H/MabinogiMobile_CLI.exe');
  assert.equal(shownPath('P:/own.exe', { __mobingiHost: { contract: 1, cli: { ...cliHook, path: () => { throw new Error('x'); } } } }), null);
});

test('the read: one hidden PowerShell, reads only; a failure or odd output is "nothing there"', async () => {
  const calls = [];
  const answer = (err, out) => (file, args, opts, cb) => { calls.push({ file, args, opts }); setImmediate(() => cb(err, Buffer.from(out, 'utf8'))); };
  const ok = await query({ execFileImpl: answer(null, '{"named":"D:\\\\Program Files (x86)\\\\MabinogiMobile","listed":[],"processes":[]}') });
  assert.deepEqual(ok, { named: ['D:\\Program Files (x86)\\MabinogiMobile'], listed: [], processes: [] });     // one value, not a list: fine
  assert.equal(calls[0].file, 'powershell.exe');
  assert.equal(calls[0].opts.windowsHide, true);
  assert.ok(calls[0].args.includes('-EncodedCommand') && calls[0].args.includes('-NonInteractive'));
  assert.deepEqual(await query({ execFileImpl: answer(new Error('no powershell'), '') }), EMPTY);
  assert.deepEqual(await query({ execFileImpl: answer(null, 'not json') }), EMPTY);
  // the script asks for the three Uninstall roots in order, the MabinogiM key, the name in both languages, the process
  assert.deepEqual(ROOTS.map((r) => r.split('\\')[0] + (r.includes('WOW6432Node') ? ' WOW' : '')), ['HKLM: WOW', 'HKLM:', 'HKCU:']);
  for (const part of ["'MabinogiM'", 'InstallLocation', 'Mabinogi ?Mobile', '마비노기 ?모바일', 'Get-Process -Name MabinogiMobile', 'QueryFullProcessImageNameW', '0x1000']) assert.ok(SCRIPT.includes(part), part);
  assert.ok(!/Set-ItemProperty|Remove-Item|New-Item|Stop-Process/.test(SCRIPT));
});

test('detect() (자동 감지): the search without the pick - standalone or in the host; MOBINGI_CLI still first; nothing -> null', async () => {
  const m = machine({ files: [PICKED, exeIn(REG)], read: { ...EMPTY, named: [REG] }, chosen: () => PICKED });
  assert.equal(await m.locator.detect(), exeIn(REG));
  const hosted = createLocator({ env: {}, exists: (p) => p === exeIn(REG) || p === PICKED, read: async () => ({ ...EMPTY, named: [REG] }), now: () => 0,
    host: () => ({ path: () => PICKED, pick: async () => ({}) }) });
  assert.equal(await hosted.detect(), exeIn(REG));
  const env = machine({ env: { MOBINGI_CLI: 'X:\\cli.exe' }, files: ['X:\\cli.exe', exeIn(REG)], read: { ...EMPTY, named: [REG] }, chosen: () => PICKED });
  assert.equal(await env.locator.detect(), 'X:\\cli.exe');
  assert.equal(await machine({ chosen: () => PICKED, files: [PICKED] }).locator.detect(), null);
});

test('detect() keeps nothing: locate()\'s answer, its 30 s wait and searched() stay as they were', async () => {
  const m = machine();
  assert.equal(await m.locator.locate(), EXE);
  const before = m.locator.searched();
  m.have.add(DEFAULT_EXES[1]);
  assert.equal(await m.locator.detect(), DEFAULT_EXES[1]);       // found at once - no 30 s wait for it
  assert.equal(await m.locator.locate(), EXE);                   // locate's miss still waits its 30 s
  assert.equal(m.locator.searched(), before);
  m.clock.t = 31 * 1000;
  assert.equal(await m.locator.locate(), DEFAULT_EXES[1]);
  const nothing = machine({ chosen: () => PICKED });
  await nothing.locator.locate();
  const said = nothing.locator.searched();
  await nothing.locator.detect();
  assert.equal(nothing.locator.searched(), said);                // (detect's own misses are not the log line)
});
