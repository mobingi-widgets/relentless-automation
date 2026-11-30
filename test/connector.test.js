// src/runner/connector.js on a fake execFile (no CLI is ever started): what may be sent, how a body is put into argv,
// how exits and refusals come back.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const connector = require('../src/runner/connector');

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

test('findExe: MOBINGI_CLI, then the game folder, then PATH', () => {
  assert.equal(connector.findExe({ MOBINGI_CLI: 'x.exe' }, (p) => p === 'x.exe'), 'x.exe');
  assert.equal(connector.findExe({}, (p) => p.startsWith('D:')), 'D:\\Program Files (x86)\\MabinogiMobile\\MabinogiMobile_CLI.exe');
  assert.equal(connector.findExe({}, () => false), 'MabinogiMobile_CLI.exe');
});
