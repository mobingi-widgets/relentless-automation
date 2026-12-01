// src/webhook.js + src/alerts.js - 웹훅 알림 (user 2026-12-01). No network: fetch is a stand-in. Made-up addresses.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const webhook = require('../src/webhook');
const alertsLib = require('../src/alerts');

const URL = `https://discord.com/api/webhooks/123456789012345678/${'a'.repeat(68)}`;
const hook = (o = {}) => ({ id: 'h1', type: 'discord', name: '내 채널', url: URL, on: true, ...o });

test('validate: Discord addresses only, names trimmed, ids unique, no address in the error text', () => {
  assert.deepEqual(webhook.validate({ hooks: [hook({ name: '  알림  ', url: ` ${URL} ` })] }).hooks[0], hook({ name: '알림' }));
  for (const host of ['discordapp.com', 'ptb.discord.com', 'canary.discord.com']) {
    const pasted = URL.replace('discord.com', host);
    assert.equal(webhook.validate({ hooks: [hook({ url: ` ${pasted}` })] }).hooks[0].url, URL, host);
  }
  for (const url of ['http://discord.com/api/webhooks/123456789/abcdefghijklmnopqrstu', 'https://discordapp.com/api/webhooks/1/x',
    'https://evil.discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz',
    'https://discordapp.com.evil.io/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz',
    'https://example.com/api/webhooks/123456789012/abcdefghijklmnopqrstuvwxyz', `${URL}?wait=true`, `${URL}/github`, '']) {
    assert.throws(() => webhook.validate({ hooks: [hook({ url })] }), (e) => /디스코드 웹훅 주소/.test(e.message) && !e.message.includes(url || '\0'));
  }
  assert.throws(() => webhook.validate({ hooks: [hook(), hook()] }), /목록/);
  assert.throws(() => webhook.validate({ hooks: [hook({ type: 'slack' })] }), /유형/);
  assert.throws(() => webhook.validate({ hooks: [hook({ name: 'x'.repeat(41) })] }), /40자/);
  assert.throws(() => webhook.validate({ hooks: Array.from({ length: 11 }, (_, i) => hook({ id: `h${i}` })) }), /목록/);
  assert.equal(webhook.validate({ hooks: [hook({ on: false })] }).hooks[0].on, false);
});

test('load / save: its own file; a broken file is an empty list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-webhook-'));
  const file = path.join(dir, 'webhooks.json');
  assert.deepEqual(webhook.load(file), { hooks: [] });
  webhook.save(file, { hooks: [hook()] });
  assert.deepEqual(webhook.load(file), { hooks: [hook()] });
  fs.writeFileSync(file, '{');
  assert.deepEqual(webhook.load(file), { hooks: [] });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('message: scenario, result, progress, wings - no mentions, no character', () => {
  const body = webhook.message({ kind: 'done', scenario: '@everyone 강철', text: '비축 목표를 달성했습니다.', percent: 100, spent: 1235 }, '극악무도한 자동화', 0);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(body.username, '극악무도한 자동화');
  const [embed] = body.embeds;
  assert.equal(embed.title, '완료 · @everyone 강철');
  assert.equal(embed.description, '비축 목표를 달성했습니다.');
  assert.deepEqual(embed.fields.map((f) => [f.name, f.value]), [['진행률', '100%'], ['정령의 날개', '1,235개 사용']]);
  const pause = webhook.message({ kind: 'pause', scenario: '', text: '게임 화면의 팝업을 닫아 주세요.', resume: true, minutes: 20, percent: 40 }, 'x').embeds[0];
  assert.equal(pause.title, '확인 필요 · 이름 없는 시나리오');
  assert.match(pause.description, /^20분째 멈춰 있습니다\.\n게임 화면의 팝업을 닫아 주세요\.\n.*인게임 팝업 닫고 재개/);
  assert.deepEqual(pause.fields.map((f) => f.name), ['진행률']);
  assert.match(webhook.message({ kind: 'halt', scenario: 's', text: '캐릭터나 접속 상태가 바뀌었습니다.' }, 'x').embeds[0].description, /다시 실행해/);
});

test('sendAll: enabled hooks only; failures name the hook and status, never the address', async () => {
  const calls = [];
  const fails = [];
  const fetch = async (url, init) => { calls.push([url, JSON.parse(init.body)]); return { ok: url === URL, status: 404 }; };
  const other = `https://discord.com/api/webhooks/987654321098765432/${'b'.repeat(68)}`;
  const hooks = [hook(), hook({ id: 'h2', name: '', url: other }), hook({ id: 'h3', on: false })];
  assert.equal(await webhook.sendAll(hooks, { kind: 'test' }, { app: 'x', fetch, fail: (...a) => fails.push(a) }), true);
  assert.equal(calls.length, 2);
  assert.deepEqual(fails, [['디스코드', 'HTTP 404']]);
  assert.equal(await webhook.sendAll([hook({ on: false })], { kind: 'test' }, { app: 'x', fetch }), null);
  const down = async () => { throw new TypeError('fetch failed'); };
  const reasons = [];
  assert.equal(await webhook.sendAll([hook()], { kind: 'test' }, { app: 'x', fetch: down, fail: (_n, r) => reasons.push(r) }), false);
  assert.deepEqual(reasons, ['연결 실패']);
});

// alerts: a clock we move by hand
function rig() {
  let t = 0;
  const sent = [];
  let answer = true;
  const alerts = alertsLib.create({ now: () => t, deliver: async (event) => { sent.push(event); return answer; } });
  const flush = () => new Promise((r) => setImmediate(r));
  return { alerts, sent, flush, at: (ms) => { t = ms; alerts.tick(); }, answer: (v) => { answer = v; } };
}

test('완료 once; the user stop nothing; the wing limit once with no repeat', async () => {
  const r = rig();
  r.alerts.start('강철');
  r.alerts.status({ state: 'progress', percent: 100 });
  r.alerts.status({ state: 'ended', outcome: 'done', text: '비축 목표를 달성했습니다.', spent: 35 });
  await r.flush();
  r.at(60 * 60000);
  assert.deepEqual(r.sent.map((e) => [e.kind, e.scenario, e.percent, e.spent]), [['done', '강철', 100, 35]]);
  r.alerts.start('강철');
  r.alerts.status({ state: 'ended', outcome: 'stopped', text: '시나리오를 중지했습니다.' });
  r.alerts.status({ state: 'ended', outcome: 'limit', text: '정령의 날개 한도 또는 잔액에 도달했습니다.', spent: 1000 });
  r.at(2 * 60 * 60000);
  assert.deepEqual(r.sent.map((e) => e.kind), ['done', 'halt']);
});

test('a 중단 that needs a person: at once, then every 10 minutes until the menu is opened or a run starts', async () => {
  const r = rig();
  r.alerts.start('강철');
  r.alerts.status({ state: 'ended', outcome: 'problem', text: '캐릭터나 접속 상태가 바뀌었습니다.' });
  r.at(9 * 60000);
  r.at(10 * 60000);
  r.at(20 * 60000);
  assert.deepEqual(r.sent.map((e) => [e.kind, e.minutes]), [['halt', 0], ['halt', 10], ['halt', 20]]);
  r.alerts.confirm();
  r.at(60 * 60000);
  assert.equal(r.sent.length, 3);
});

test('a popup pause: at once, every 10 minutes until the run goes on; confirm() does not end it', () => {
  const r = rig();
  r.alerts.start('강철');
  r.alerts.status({ state: 'blocked', kind: 'continuous_run_limit', manual: true, text: '게임 화면의 팝업을 닫아 주세요.' });
  r.alerts.confirm();
  r.at(10 * 60000);
  r.alerts.status({ state: 'running', text: '시나리오를 다시 진행합니다.' });
  r.at(30 * 60000);
  assert.deepEqual(r.sent.map((e) => [e.kind, e.resume, e.minutes]), [['pause', true, 0], ['pause', true, 10]]);
});

test('loading is quiet; a dialogue pause only if it is still there after a minute; the tannin request repeats', () => {
  const r = rig();
  r.alerts.start('키트');
  r.alerts.status({ state: 'blocked', kind: 'loading', manual: false, text: '게임 로딩을 기다립니다.' });
  r.alerts.status({ state: 'blocked', kind: 'dialogue', manual: false, text: '게임 화면의 팝업을 닫아 주세요.' });
  r.at(30000);
  r.alerts.status({ state: 'running', text: '' });
  r.at(5 * 60000);
  assert.equal(r.sent.length, 0);
  r.alerts.status({ state: 'blocked', kind: 'dialogue', manual: false, text: '게임 화면의 팝업을 닫아 주세요.' });
  r.at(5 * 60000 + 60000);
  assert.deepEqual(r.sent.map((e) => [e.kind, e.resume]), [['pause', false]]);
  r.alerts.status({ state: 'manual', text: '타닌 가루가 3개 부족합니다. 나뭇가지를 직접 분해해 주세요.' });
  r.at(20 * 60000);
  assert.deepEqual(r.sent.map((e) => e.kind), ['pause', 'pause', 'pause']);
  r.alerts.status({ state: 'ended', outcome: 'stopped', text: '' });
  r.at(90 * 60000);
  assert.equal(r.sent.length, 3);
});

test('a retry: 확인 필요 at once and every 10 minutes (its own clock), not at each try; ends when a try goes through', () => {
  const r = rig();
  r.alerts.start('강철');
  const retry = (n) => r.alerts.status({ state: 'blocked', kind: 'retry', manual: false, retry: n, text: '게임 로딩 · 다시 시도합니다.' });
  retry(1);
  r.at(3 * 60000);
  r.alerts.status({ state: 'running', text: '강철괴 · 가공 등록' });
  retry(2);
  r.alerts.confirm();
  r.at(10 * 60000);
  r.at(20 * 60000);
  assert.deepEqual(r.sent.map((e) => [e.kind, e.retry, e.resume, e.minutes]), [['pause', true, false, 0], ['pause', true, false, 10], ['pause', true, false, 20]]);
  r.alerts.status({ state: 'running', text: '시나리오를 다시 진행합니다.', resumed: true });
  r.at(60 * 60000);
  assert.equal(r.sent.length, 3);
  retry(1);
  r.alerts.status({ state: 'ended', outcome: 'stopped', text: '' });
  r.at(90 * 60000);
  assert.equal(r.sent.length, 4);
  const body = webhook.message({ kind: 'pause', retry: true, scenario: 's', text: '게임 로딩 · 다시 시도합니다.', minutes: 10 }, 'x').embeds[0];
  assert.equal(body.title, '확인 필요 · s');
  assert.equal(body.description, '10분째 다시 시도하고 있습니다.\n게임 로딩 · 다시 시도합니다.\n앱이 계속 다시 시도하고 있습니다.');
});

test('a retry that clears by itself (quiet): nothing for 10 minutes, then 확인 필요 every 10; one needing a person takes over at once', () => {
  const r = rig();
  r.alerts.start('강철');
  const quiet = (text) => r.alerts.status({ state: 'blocked', kind: 'retry', manual: false, quiet: true, text });
  quiet('게임 로딩 · 다시 시도합니다.');
  r.at(9 * 60000);
  r.alerts.status({ state: 'running', text: '시나리오를 다시 진행합니다.', resumed: true });
  r.at(30 * 60000);
  assert.equal(r.sent.length, 0);                       // cleared within 10 minutes: nothing
  quiet('강철괴 · 수령할 완료 가공 없음 · 다시 시도합니다.');
  r.at(40 * 60000);
  r.at(50 * 60000);
  assert.deepEqual(r.sent.map((e) => [e.kind, e.minutes, e.quiet]), [['pause', 10, true], ['pause', 20, true]]);
  r.alerts.status({ state: 'blocked', kind: 'retry', manual: true, text: '강철괴 · AI 연속 실행 확인 창 · 닫으면 다시 진행합니다.' });
  assert.deepEqual(r.sent.at(-1).text, '강철괴 · AI 연속 실행 확인 창 · 닫으면 다시 진행합니다.');
  assert.equal(r.sent.length, 3);
  r.alerts.status({ state: 'blocked', kind: 'loading', manual: false, quiet: true, text: '게임 로딩을 기다립니다.' });
  r.at(55 * 60000);
  assert.equal(r.sent.length, 3);                       // a quiet one does not delay the person-needed clock
});

test('a heavy bag: 확인 필요 at once and every 10 minutes with the latest percent; ends when the run goes on', () => {
  const r = rig();
  r.alerts.start('강철');
  r.alerts.status({ state: 'blocked', kind: 'weight', manual: false, text: '가방 무게 96% · 90% 아래로 줄이면 다시 진행합니다.' });
  r.alerts.status({ state: 'blocked', kind: 'weight', manual: false, again: true, text: '가방 무게 93% · 90% 아래로 줄이면 다시 진행합니다.' });
  r.alerts.status({ state: 'note', text: '' });
  r.alerts.confirm();
  r.at(10 * 60000);
  r.alerts.status({ state: 'running', text: '시나리오를 다시 진행합니다.', resumed: true });
  r.at(40 * 60000);
  assert.deepEqual(r.sent.map((e) => [e.kind, e.hold, e.minutes, e.text]), [
    ['pause', 'weight', 0, '가방 무게 96% · 90% 아래로 줄이면 다시 진행합니다.'],
    ['pause', 'weight', 10, '가방 무게 93% · 90% 아래로 줄이면 다시 진행합니다.']]);
  const body = webhook.message({ kind: 'pause', hold: 'weight', scenario: 's', text: '가방 무게 93% · 90% 아래로 줄이면 다시 진행합니다.', minutes: 10 }, 'x').embeds[0];
  assert.equal(body.description, '10분째 멈춰 있습니다.\n가방 무게 93% · 90% 아래로 줄이면 다시 진행합니다.');
});

test('a one-time alert nobody took is tried once more after a minute; nothing on, nothing retried', async () => {
  const r = rig();
  r.answer(false);
  r.alerts.start('강철');
  r.alerts.status({ state: 'ended', outcome: 'done', text: '완료' });
  await r.flush();
  r.at(30000);
  r.at(60000);
  await r.flush();
  r.at(10 * 60000);
  assert.equal(r.sent.length, 2);
  const q = rig();
  q.answer(null);
  q.alerts.start('강철');
  q.alerts.status({ state: 'ended', outcome: 'limit', text: '한도' });
  await q.flush();
  q.at(10 * 60000);
  assert.equal(q.sent.length, 1);
});
