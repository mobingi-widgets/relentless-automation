// src/runner/connector.js on a fake execFile (no CLI is ever started): what may be sent, how a body is put into argv,
// how exits and refusals come back.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const connector = require('../src/runner/connector');
const words = require('../src/runner/words');

function fake(answers) {
  const sent = [];
  const execFileImpl = (exe, argv, options, cb) => {
    sent.push({ argv, timeout: options.timeout });
    const a = answers.shift() ?? { code: 0, out: '{}' };
    const err = a.code ? Object.assign(new Error('x'), { code: a.code, killed: !!a.killed }) : a.enoent ? Object.assign(new Error('x'), { code: 'ENOENT' }) : null;
    setImmediate(() => cb(err, Buffer.from(a.out ?? '', 'utf8')));
  };
  const lastPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ra-conn-')), 'last-response.json');
  return { api: connector.create({ exe: 'fake.exe', execFileImpl, lastPath }), sent, lastPath };
}

test('only the runner\'s commands go out - the rest is refused before a process starts', async () => {
  const { api, sent } = fake([]);
  for (const command of ['write_chat', 'play_music_score', 'change_instrument', 'stand_up', 'nope']) {
    await assert.rejects(api.call(command), connector.MMError);
  }
  assert.equal(sent.length, 0);
  for (const command of ['execute_gathering', 'execute_altering', 'execute_crafting']) assert.ok(connector.PAID.has(command));
  assert.ok(connector.ALLOWED.has('stop_action') && connector.ALLOWED.has('get_items'));
});

test('bodies: objects as compact JSON, Korean as base64, ASCII as it is', async () => {
  assert.equal(connector.encodeBody(null), null);
  assert.equal(connector.encodeBody('abc'), 'abc');
  assert.equal(connector.encodeBody({ craftCount: 2 }), '{"craftCount":2}');
  const ko = connector.encodeBody({ displayName: '강철괴' });
  assert.match(ko, /^base64:/);
  assert.equal(Buffer.from(ko.slice(7), 'base64').toString('utf8'), '{"displayName":"강철괴"}');
  const { api, sent } = fake([{ out: '[]' }]);
  await api.call('get_craftable_items', '전문 캠프파이어 키트');
  assert.equal(sent[0].argv[0], 'get_craftable_items');
  assert.match(sent[0].argv[1], /^base64:/);
});

test('reads get a timeout, actions a long one (the game ends an action by 9 minutes)', async () => {
  const { api, sent } = fake([{ out: '{}' }, { out: '{}' }]);
  await api.call('get_items');
  await api.call('execute_gathering', { displayName: 'x' }, { allowError: true });
  assert.ok(sent[0].timeout <= 60000);
  assert.ok(sent[1].timeout >= 10 * 60 * 1000);
});

test('exit codes: MMError with the code (exit 3 = canceled, as the runner looks for it)', async () => {
  const { api } = fake([{ code: 3 }, { code: 5, out: '{"reason":"game_off"}' }, { enoent: true }]);
  await assert.rejects(api.call('execute_gathering', { displayName: 'x' }), (e) => e instanceof connector.MMError && e.message.includes('execute_gathering -> exit 3 ('));
  await assert.rejects(api.call('get_items'), /exit 5/);
  await assert.rejects(api.call('get_items'), /찾지 못했습니다/);
});

test('a game refusal: GameError, or the body itself with allowError', async () => {
  const { api } = fake([{ out: '{"error":"blocked","kind":"loading"}' }, { out: '{"error":"blocked","kind":"loading"}' }]);
  await assert.rejects(api.call('get_items'), (e) => e instanceof connector.GameError && e.code === 'blocked');
  assert.deepEqual(await api.call('execute_crafting', { displayName: 'x' }, { allowError: true }), { error: 'blocked', kind: 'loading' });
});

test('an empty stdout: the CLI\'s last-response.json only if written just now', async () => {
  const { api, lastPath } = fake([{ out: '' }, { out: '' }]);
  fs.writeFileSync(lastPath, '{"fresh":1}');
  assert.deepEqual(await api.call('get_activity'), { fresh: 1 });
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(lastPath, old, old);
  await assert.rejects(api.call('get_activity'), /읽을 수 없는 응답/);
});

test('who: bag max weight | class, null while loading', async () => {
  const { api } = fake([
    { out: JSON.stringify({ Vitals: { InventoryWeightMax: 1030.2 }, EnabledCombatJobDisplayName: { Value: '전사' } }) },
    { out: JSON.stringify({ Vitals: { InventoryWeightMax: 0 }, EnabledCombatJobDisplayName: '전사' }) },
  ]);
  assert.equal(await api.who(), '1030|전사');
  assert.equal(await api.who(), null);
});

// where the exe is: findcli.js (findcli.test.js); here that a call asks it and a missing one says where it looked -
// in the log's detail, not the text (words.failure)
test('the exe comes from findcli; a missing one: the text says so, the detail where it looked', async () => {
  const seen = [];
  const api = connector.create({ locate: async () => 'MabinogiMobile_CLI.exe', searched: () => '찾아본 곳: 레지스트리 없음 · PATH',
    execFileImpl: (exe, argv, options, cb) => { seen.push(exe); setImmediate(() => cb(Object.assign(new Error('spawn'), { code: 'ENOENT' }))); } });
  const error = await api.call('get_my_info').catch((e) => e);
  assert.deepEqual(seen, ['MabinogiMobile_CLI.exe']);
  assert.ok(error instanceof connector.MMError);
  assert.deepEqual(words.failure(error), { text: 'AI 커넥터를 찾지 못했습니다 · 우클릭 → 커넥터 위치 지정…', detail: '찾아본 곳: 레지스트리 없음 · PATH', noexe: true });
});

// the mobingi-addon host's game broker (docs/game-broker-design.md) answers reads from a cache of at least 5 s and
// reads anew when execFile's options say mobingiFresh: true. Node ignores the option: the app installed on its own runs
// the same.
test('fresh reads carry mobingiFresh: true; other calls carry no such option', async () => {
  const seen = [];
  const execFileImpl = (exe, argv, options, cb) => { seen.push({ command: argv[0], options }); setImmediate(() => cb(null, Buffer.from('{}'))); };
  const api = connector.create({ exe: 'fake.exe', execFileImpl, lastPath: path.join(os.tmpdir(), 'ra-none.json') });
  await api.call('get_currencies', null, { fresh: true });
  await api.call('get_items');
  await api.call('execute_crafting', { displayName: 'x', craftCount: 1 }, { allowError: true });
  await api.who({ fresh: true }).catch(() => {});
  await api.who().catch(() => {});
  assert.deepEqual(seen.map((s) => [s.command, s.options.mobingiFresh]),
    [['get_currencies', true], ['get_items', undefined], ['execute_crafting', undefined], ['get_my_info', true], ['get_my_info', undefined]]);
  assert.ok(seen.every((s) => !('mobingiFresh' in s.options) || s.options.mobingiFresh === true));
  for (const s of seen) assert.equal(s.options.encoding, 'buffer');
});

test('installed on its own: Node\'s real execFile ignores mobingiFresh (same output, same exit)', async () => {
  const { execFile } = require('node:child_process');
  const run = (options) => new Promise((resolve) => execFile(process.execPath, ['-e', 'process.stdout.write("ok");process.exit(5)'],
    { windowsHide: true, timeout: 30000, encoding: 'buffer', ...options }, (err, stdout) => resolve({ code: err?.code, out: stdout.toString() })));
  assert.deepEqual(await run({ mobingiFresh: true }), await run({}));
  assert.deepEqual(await run({ mobingiFresh: true }), { code: 5, out: 'ok' });
});

test('package.json declares the game broker cache only with the fresh reads in (mobingi.gameCache 1)', () => {
  assert.equal(require('../package.json').mobingi?.gameCache, 1);
});
