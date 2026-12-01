// src/agent-commands.js - the agent channel's commands (user 2026-12-02), on stand-in deps: no Electron, no game, no
// network. Made-up addresses and stock.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const agentCommands = require('../src/agent-commands');

const URL = `https://discord.com/api/webhooks/123456789012345678/${'a'.repeat(64)}wxyz`;

function rig(o = {}) {
  const calls = [];
  let scenarios = { selected: 's1', entries: [
    { id: 's1', name: '강철괴 비축', goals: [{ type: 'stockpile', item: 'steel', quantity: 800, options: [] }] },
    { id: 's2', name: '옷감 비축', goals: [{ type: 'stockpile', item: 'cloth', quantity: 72, options: [] }] }] };
  let hooks = { hooks: [] };
  const state = { active: false, busy: false, blocked: false, stopping: null, ...o.state };
  const deps = {
    state: () => state,
    scenarios: () => scenarios,
    saveScenarios: (next) => { scenarios = next; calls.push(['saveScenarios']); },
    start: (entry, budget, by, balance) => { calls.push(['start', entry.id, budget, by, balance]); state.busy = true; return true; },
    stop: (force) => calls.push(['stop', force]),
    resume: () => calls.push(['resume']),
    hooks: () => hooks,
    saveHooks: (next, note) => { hooks = next; calls.push(['saveHooks', note]); },
    testHook: async (hook) => ({ ok: true, text: `보냈습니다 ${hook.name}` }),
    balance: async () => { calls.push(['balance']); if (o.balance instanceof Error) throw o.balance; return o.balance ?? 73000; },
  };
  const commands = Object.fromEntries(agentCommands.create(deps).map((c) => [c.name, c]));
  const run = async (name, args = {}, ctx = { by: 'test' }) => commands[name].handler(args, ctx);
  return { commands, run, calls, state, scenarios: () => scenarios, hooks: () => hooks };
}
const refused = (code) => (e) => e instanceof agentCommands.AgentError && e.code === code;

test('start: --budget required and at most 20 % of the wings held now (measured there) - refusals spend nothing', async () => {
  const r = rig({ balance: 10000 });
  await assert.rejects(r.run('start', {}), refused('no_budget'));
  await assert.rejects(r.run('start', { budget: 7 }), refused('bad_args'));
  await assert.rejects(r.run('start', { budget: 10005 }), refused('bad_args'));
  await assert.rejects(r.run('start', { budget: 2005 }), (e) => refused('over_balance_share')(e) && e.extra.balance === 10000 && e.extra.max === 2000 && e.extra.requested === 2005);
  assert.ok(!r.calls.some(([c]) => c === 'start'));
  assert.deepEqual(await r.run('start', { budget: '2000' }), { started: true, scenario: { id: 's1', name: '강철괴 비축' }, budget: 2000, balance: 10000 });
  assert.deepEqual(r.calls.at(-1), ['start', 's1', 2000, 'test', 10000]);
  await assert.rejects(r.run('start', { budget: 5 }), refused('busy'));
});

test('start: an unreadable balance or no such scenario = refused; no stored agent limit (user 12-02)', async () => {
  await assert.rejects(rig({ balance: new Error('exit 5') }).run('start', { budget: 1000 }), (e) => refused('not_now')(e) && /exit 5/.test(e.message));
  const r = rig();
  await assert.rejects(r.run('start', { budget: 100, scenario: 'nope' }), refused('bad_args'));
  assert.equal((await r.run('start', { budget: 100, scenario: 's2' })).scenario.id, 's2');
  assert.deepEqual(await r.run('limits'), { max: 10000, step: 5, balanceShare: 0.2 });
  assert.equal(r.commands.start.kind, 'paid');
  assert.equal(r.commands.start.budgetArg, 'budget');
});

test('status / stop / resume follow the widget', async () => {
  const r = rig({ state: { active: true, busy: true, blocked: true, needsResume: true,
    pause: { kind: 'retry', text: '강철괴 · AI 연속 실행 확인 창 · 닫으면 다시 진행합니다.', quiet: false }, note: '', workPath: ['강철괴'] } });
  const s = await r.run('status');
  assert.equal(s.state, 'paused');
  assert.equal(s.needsPerson, true);
  assert.match(s.pause.text, /닫으면 다시 진행/);
  await r.run('resume');
  assert.deepEqual(await r.run('stop', { force: true }), { stopping: 'force' });
  assert.deepEqual(r.calls, [['resume'], ['stop', true]]);
  const idle = rig();
  assert.equal((await idle.run('status')).state, 'idle');
  await assert.rejects(idle.run('stop'), refused('not_now'));
  await assert.rejects(idle.run('resume'), refused('not_now'));
});

test('webhooks: the address is write-only - set + last 4 back, never in answers or the log note', async () => {
  const r = rig();
  const added = await r.run('webhook.add', { name: '길드', url: ` ${URL.replace('discord.com', 'discordapp.com')}` });
  assert.deepEqual({ ...added, id: 'x' }, { id: 'x', type: 'discord', name: '길드', on: true, urlSet: true, urlTail: 'wxyz' });
  assert.equal(r.hooks().hooks[0].url, URL);                      // old domain saved as discord.com
  const listed = JSON.stringify(await r.run('webhooks'));
  assert.ok(!listed.includes('discord.com') && !listed.includes('123456789012345678') && !listed.includes('a'.repeat(20)));
  assert.deepEqual(r.calls.map(([, note]) => note), ['웹훅 추가 · 길드']);
  await assert.rejects(r.run('webhook.add', { url: 'https://example.com/api/webhooks/1/abc' }),
    (e) => refused('bad_args')(e) && !e.message.includes('example.com'));
  const edited = await r.run('webhook.edit', { id: added.id, on: 'off', name: '알림' });
  assert.equal(edited.on, false);
  assert.equal(edited.name, '알림');
  assert.equal(r.hooks().hooks[0].url, URL);
  assert.equal(r.commands['webhook.delete'].requiresConfirm, true);
  assert.equal(await r.commands['webhook.delete'].preview({ id: added.id }), '웹훅 「알림」을(를) 지웁니다(주소도 함께).');
  assert.deepEqual(await r.run('webhook.test', { id: added.id }), { ok: true, text: '보냈습니다 알림' });
  assert.deepEqual(await r.run('webhook.delete', { id: added.id }), { deleted: '알림' });
  assert.deepEqual(r.hooks(), { hooks: [] });
  assert.ok(r.commands['webhook.add'].args.find((a) => a.name === 'url').secret);
  assert.ok(r.commands['webhook.edit'].args.find((a) => a.name === 'url').secret);
});

test('scenarios: select / save / delete with the editor\'s own checks; not while running', async () => {
  const r = rig();
  assert.deepEqual((await r.run('scenarios')).entries.map((e) => [e.id, e.goals[0].label]), [['s1', '강철괴'], ['s2', '옷감+']]);
  assert.deepEqual(await r.run('scenario.select', { id: 's2' }), { selected: 's2' });
  const saved = await r.run('scenario.save', { name: '합금 비축', goals: '[{"item":"alloy-steel","quantity":50,"options":["steel","iron","copper"]}]', select: true });
  assert.equal(saved.name, '합금 비축');
  assert.deepEqual(saved.goals[0].options, ['copper', 'steel', 'iron']);
  assert.equal(r.scenarios().selected, saved.id);
  await assert.rejects(r.run('scenario.save', { name: '빈', goals: '[]' }), refused('bad_args'));
  await assert.rejects(r.run('scenario.save', { name: 'x', goals: '[{"item":"gold","quantity":1,"options":[]}]' }), refused('bad_args'));
  assert.equal(r.commands['scenario.delete'].requiresConfirm, true);
  assert.deepEqual(await r.run('scenario.delete', { id: saved.id }), { deleted: '합금 비축', selected: 's1' });
  r.state.busy = true;
  await assert.rejects(r.run('scenario.select', { id: 's1' }), refused('busy'));
  await assert.rejects(r.run('scenario.save', { name: 'y', goals: '[]' }), refused('busy'));
});

test('every command follows the contract shape', () => {
  for (const c of Object.values(rig().commands)) {
    assert.ok(['read', 'free', 'paid'].includes(c.kind), c.name);
    assert.equal(typeof c.summary, 'string', c.name);
    assert.equal(typeof c.handler, 'function', c.name);
    for (const a of c.args ?? []) assert.ok(['string', 'number', 'bool'].includes(a.type), `${c.name} ${a.name}`);
    if (c.requiresConfirm) assert.equal(typeof c.preview, 'function', c.name);
  }
});
