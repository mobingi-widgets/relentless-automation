// webhook.js - 웹훅 알림 (user 2026-12-01): where alerts go (webhooks.json in the app data, not overlay.json) and what a
// Discord webhook gets. The address is a secret: it is only kept in that file and posted to - never written to the app
// log, a toast or an error text (sendAll's failures name the hook and the HTTP status only).
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TYPES = { discord: { label: '디스코드' } };
const MAX_HOOKS = 10;
const MAX_NAME = 40;
const DISCORD = /^https:\/\/discord\.com\/api\/webhooks\/\d{5,30}\/[\w-]{20,120}$/;
const COLORS = { done: 0x2ecc71, halt: 0xe74c3c, pause: 0xf1c40f, test: 0x5aa9d7 };

const validUrl = (type, url) => type === 'discord' && typeof url === 'string' && DISCORD.test(url);
// what people paste: the old discordapp.com and the ptb. / canary. clients' addresses are the same webhook - kept (and
// sent) as discord.com, the one place this app posts to
const OTHER_HOSTS = /^https:\/\/(?:discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\//;
const normalize = (url) => (typeof url === 'string' ? url.trim().replace(OTHER_HOSTS, 'https://discord.com/api/webhooks/') : '');
const label = (hook) => hook.name || TYPES[hook.type]?.label || '웹훅';

// -> { hooks: [{ id, type, name, url, on }] }; throws an Error whose message is for the dialog (never the address)
function validate(input) {
  if (!input || !Array.isArray(input.hooks) || input.hooks.length > MAX_HOOKS) throw new Error('웹훅 목록을 확인할 수 없습니다.');
  const ids = new Set();
  const hooks = input.hooks.map((hook) => {
    if (!hook || typeof hook.id !== 'string' || !/^[\w-]{1,64}$/.test(hook.id) || ids.has(hook.id)) throw new Error('웹훅 목록을 확인할 수 없습니다.');
    ids.add(hook.id);
    if (!TYPES[hook.type]) throw new Error('지원하지 않는 웹훅 유형입니다.');
    const name = typeof hook.name === 'string' ? hook.name.trim() : '';
    if (name.length > MAX_NAME) throw new Error(`이름은 ${MAX_NAME}자까지입니다.`);
    const url = normalize(hook.url);
    if (!validUrl(hook.type, url)) throw new Error(`${name ? `${name}: ` : ''}디스코드 웹훅 주소(https://discord.com/api/webhooks/…)를 확인해 주세요.`);
    return { id: hook.id, type: hook.type, name, url, on: hook.on !== false };
  });
  return { hooks };
}

function load(file) {
  try { return validate(JSON.parse(fs.readFileSync(file, 'utf8'))); }
  catch { return { hooks: [] }; }
}

function save(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

// event: { kind: 'done' | 'halt' | 'pause' | 'test', scenario, text, percent, spent, minutes, resume }
function message(event, app, now = Date.now()) {
  const scenario = event.scenario || '이름 없는 시나리오';
  const lines = [];
  if (event.minutes) {
    lines.push(event.retry ? `${event.minutes}분째 다시 시도하고 있습니다.` : event.kind === 'pause' ? `${event.minutes}분째 멈춰 있습니다.`
      : `${event.minutes}분째 확인을 기다립니다.`);
  }
  let title;
  if (event.kind === 'done') {
    title = `완료 · ${scenario}`;
    lines.push(event.text);
  } else if (event.kind === 'halt') {
    title = `중단 · ${scenario}`;
    lines.push(event.text, '확인한 뒤 다시 실행해 주세요.');
  } else if (event.kind === 'pause') {
    title = `확인 필요 · ${scenario}`;
    lines.push(event.text);
    if (event.retry) lines.push('앱이 계속 다시 시도하고 있습니다.');
    if (event.resume) lines.push('팝업을 닫은 뒤 위젯 메뉴에서 「인게임 팝업 닫고 재개」를 눌러 주세요.');
  } else {
    title = '시험 알림';
    lines.push('이 채널로 시나리오 완료 · 중단 알림을 보냅니다.');
  }
  const fields = [];
  if (Number.isFinite(event.percent)) fields.push({ name: '진행률', value: `${event.percent}%`, inline: true });
  if (Number.isInteger(event.spent)) fields.push({ name: '정령의 날개', value: `${event.spent.toLocaleString('ko-KR')}개 사용`, inline: true });
  return { username: app, allowed_mentions: { parse: [] }, embeds: [{ title: title.slice(0, 256),
    description: lines.filter(Boolean).join('\n').slice(0, 2000), color: COLORS[event.kind], fields,
    timestamp: new Date(now).toISOString() }] };
}

// -> { ok: true } | { ok: false, reason } (reason: 'HTTP 404' / '시간 초과' / '연결 실패' - no address)
async function post(hook, body, fetch, timeout = 10000) {
  if (!validUrl(hook.type, hook.url)) return { ok: false, reason: '주소 형식' };
  try {
    const response = await fetch(hook.url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeout), redirect: 'error' });
    return response.ok ? { ok: true } : { ok: false, reason: `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, reason: error?.name === 'TimeoutError' ? '시간 초과' : '연결 실패' };
  }
}

// every enabled hook; -> true when at least one took it, null when none is enabled. fail(name, reason) for the app log.
async function sendAll(hooks, event, { app, fetch, fail = () => {} }) {
  const enabled = hooks.filter((hook) => hook.on);
  if (!enabled.length) return null;
  const body = message(event, app);
  const results = await Promise.all(enabled.map(async (hook) => {
    const result = await post(hook, body, fetch);
    if (!result.ok) fail(label(hook), result.reason);
    return result.ok;
  }));
  return results.some(Boolean);
}

module.exports = { TYPES, MAX_HOOKS, validate, validUrl, normalize, load, save, message, post, sendAll, label };
