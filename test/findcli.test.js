// findcli.js (user 12-06): where MabinogiMobile_CLI.exe is, step by step, with a stand-in registry / process read and a
// stand-in file check - nothing real is read. The same file in 극악무도한 자동화 · 숙제도우미 · 무게추.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const up = fs.existsSync(path.join(__dirname, '..', 'src', 'findcli.js')) ? '..' : path.join('..', '..');
const { createLocator, exeIn, query, SCRIPT, ROOTS, EXE, DEFAULT_EXES } = require(path.join(__dirname, up, 'src', 'findcli.js'));

const EMPTY = { named: [], listed: [], processes: [] };
const REG = 'G:\\Games\\MabinogiMobile';
const RUNNING = 'H:\\Somewhere\\Mabi';
// a locator over a made-up machine: files = the exes that exist, reads = the registry / process answer
function machine({ files = [], read = EMPTY, env = {}, clock = { t: 0 } } = {}) {
  const have = new Set(files);
  const counted = { reads: 0 };
  const locator = createLocator({ env, exists: (p) => have.has(p), read: async () => { counted.reads += 1; return read; }, now: () => clock.t });
  return { locator, have, counted, clock };
}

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
    'H:\\Somewhere\\Mabi\\MabinogiMobile_CLI.exe · C: ~ F:\\Program Files (x86)\\MabinogiMobile · PATH');
  const bare = machine();
  await bare.locator.locate();
  assert.equal(bare.locator.searched(), '찾아본 곳: 레지스트리 없음 · 실행 중인 게임 없음 · C: ~ F:\\Program Files (x86)\\MabinogiMobile · PATH');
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
