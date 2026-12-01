// agent.js - the AI agents' window into an app (user 2026-12-02: "앱마다 창구, 호스트도 포함"; docs/agent-channel-design.md
// in the workspace). Always on (no switch - user 2026-12-02); what keeps it safe is code, not a setting:
// - 127.0.0.1 only, a port the OS picks, a fresh token each start in the user's own profile
//   (%APPDATA%\mobingi-agent\endpoints\<program>-<pid>.json - the CLI finds the apps there); a browser cannot reach it:
//   an Origin header, a Host that is not 127.0.0.1:<port>, no X-Mobingi-Agent header -> refused
// - what only a person does is not here at all: the notices' consent, the game's own popups, reviving
// - every call is written to the app's own log ("에이전트", who, what, how it ended); a secret argument as ****
// - starting something that spends 정령의 날개 (kind 'paid'): only with a budget, and only a budget of at most a fifth of
//   the wings there are now, read at that moment (user 2026-12-02 - no limit setting in the apps)
// Inside mobingi-addon an add-on does not open a port: create() finds the host's broker (globalThis hook) and registers
// there - the app's code is the same either way. The CLI (mobingi-agent.cmd / .ps1 next to this file) only finds an
// endpoint and posts JSON; every text it prints comes from here.
//
//   const ch = agent.create({ app, name, version, dev, log, applog, consent, show, hide, updates, wings, commands })
//   ch.start(); ch.stop();
//   command: { name, kind: 'read'|'free'|'paid', summary, args: [{ name, type, required, enum, secret, doc }], returns,
//              requiresConfirm, preview(args, ctx), budgetArg, notes, handler(args, ctx) }   ctx = { by, yes }
//   throw agent.fail(code, message, extra)  ->  exit by code (EXIT below)
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONTRACT = 1;
const HOOK = '__mobingiAgentBroker';
const MAX_BODY = 64 * 1024;
// exit codes, as the game CLI's: 0 done · 2 cannot (nothing changed) · 3 cancelled · 4 unknown · 5 not delivered
const EXIT = {
  bad_args: 2, not_now: 2, busy: 2, needs_yes: 2, no_budget: 2, over_balance_share: 2,
  cancelled: 3, unknown_command: 4, unknown_app: 4, not_running: 5, needs_user: 5, contract: 5,
};
const SHARE = 0.2;                       // a paid start's budget: at most a fifth of the wings there are now

class AgentError extends Error {
  constructor(code, message, extra) { super(message || code); this.agentError = true; this.code = code; this.extra = extra || {}; }
}
const fail = (code, message, extra) => new AgentError(code, message, extra);
const exitOf = (code) => EXIT[code] || 2;
const isFail = (e) => !!(e && e.agentError && e.code);

// ------------------------------------------------------------------ text (the CLI prints what these make)
const scalar = (v) => (v === null || v === undefined ? '-' : typeof v === 'object' ? JSON.stringify(v) : String(v));
function textOf(v, indent = '') {
  if (v === null || v === undefined) return `${indent}-`;
  if (typeof v !== 'object') return `${indent}${v}`;
  if (Array.isArray(v)) {
    if (!v.length) return `${indent}(없음)`;
    return v.map((x) => (x && typeof x === 'object' && !Array.isArray(x)
      ? `${indent}- ${Object.entries(x).map(([k, y]) => `${k}=${scalar(y)}`).join(' · ')}` : `${indent}- ${scalar(x)}`)).join('\n');
  }
  if (typeof v.text === 'string') return v.text.split('\n').map((l) => indent + l).join('\n');
  return Object.entries(v).map(([k, x]) => (x && typeof x === 'object' && (Array.isArray(x) ? x.length : Object.keys(x).length)
    ? `${indent}${k}:\n${textOf(x, `${indent}  `)}` : `${indent}${k}: ${scalar(x)}`)).join('\n');
}
const publicDef = (d) => {
  const { handler, preview, ...rest } = d;
  return { ...rest, args: (d.args || []).map((a) => ({ ...a })) };
};
function docText(appName, d) {
  const lines = [`${d.name} · ${d.kind}${d.requiresConfirm ? ' · --yes 필요' : ''} — ${d.summary || ''}`, `  앱: ${appName}`];
  for (const a of d.args || []) {
    lines.push(`  ${a.required ? '<' : '['}${a.name}${a.required ? '>' : ']'} ${a.type || 'string'}${a.enum ? ` (${a.enum.join('|')})` : ''}${a.secret ? ' · 비밀(기록에 ****, 값 대신 @stdin을 주면 표준 입력에서)' : ''}${a.doc ? ` — ${a.doc}` : ''}`);
  }
  if (d.kind === 'paid') lines.push(`  날개: --${d.budgetArg || 'budget'} 필수 · 지금 잔액의 20% 이하(넘으면 over_balance_share)`);
  if (d.returns) lines.push(`  돌려줌: ${d.returns}`);
  for (const n of d.notes || []) lines.push(`  주의: ${n}`);
  return lines.join('\n');
}

// ------------------------------------------------------------------ arguments
// in = { pos: [...], named: {...} } from the CLI: positionals fill args in order, --name value by name
function parseArgs(def, input) {
  const args = {};
  const pos = Array.isArray(input && input.pos) ? [...input.pos] : [];
  const named = (input && input.named) || {};
  const list = def.args || [];
  for (const a of list) {
    let v = Object.prototype.hasOwnProperty.call(named, a.name) ? named[a.name] : undefined;
    if (v === undefined && pos.length) v = pos.shift();
    if (v === undefined || v === null || v === '') {
      if (a.required) throw fail('bad_args', `${a.name}이(가) 필요합니다`, { arg: a.name });
      continue;
    }
    const bad = (what) => fail('bad_args', `${a.name}: ${what}`, { arg: a.name });
    if (a.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n)) throw bad('숫자가 아닙니다');
      v = n;
    } else if (a.type === 'bool') {
      if (v === true || v === false) { /* as it is */ } else if (/^(1|true|on|yes|켬|예)$/i.test(String(v))) v = true;
      else if (/^(0|false|off|no|끔|아니오)$/i.test(String(v))) v = false;
      else throw bad('on|off 중 하나');
    } else v = String(v);
    if (a.enum && !a.enum.map(String).includes(String(v))) throw bad(`${a.enum.join('|')} 중 하나`);
    args[a.name] = v;
  }
  const known = new Set(list.map((a) => a.name));
  const extra = Object.keys(named).filter((k) => !known.has(k));
  if (extra.length) throw fail('bad_args', `모르는 인자: ${extra.join(', ')}`, { args: extra });
  if (pos.length) throw fail('bad_args', `남는 인자 ${pos.length}개`);
  return args;
}
function masked(def, input) {
  const secret = new Set((def && def.args || []).filter((a) => a.secret).map((a) => a.name));
  const out = { ...((input && input.named) || {}) };
  for (const k of Object.keys(out)) if (secret.has(k)) out[k] = '****';
  const pos = Array.isArray(input && input.pos) ? input.pos.map((v, i) => {
    const a = (def && def.args || [])[i];
    return a && a.secret && !Object.prototype.hasOwnProperty.call((input && input.named) || {}, a.name) ? '****' : v;
  }) : [];
  return [...pos.map(scalar), ...Object.entries(out).map(([k, v]) => `--${k} ${scalar(v)}`)].join(' ');
}

// ------------------------------------------------------------------ the app's side
function create(o) {
  const app = o.app;
  let unregister = null;
  let server = null;
  const reads = new Map();             // command -> last logged time (a read is written once a minute, not each poll)
  const logLine = (level, msg, detail) => { try { if (o.log) o.log(level, '에이전트', msg, detail); } catch { /* the log is best-effort */ } };

  // the commands every app has (the host answers update.* for its add-ons: broker)
  const common = [
    { name: 'info', kind: 'read', summary: '앱 이름 · 판 · 이용 안내 동의 · 호스트 안 실행 여부',
      handler: async () => ({ app, name: o.name, version: o.version, install: o.dev ? 'dev' : 'installed', consent: consentOk(),
        inHost: !!unregister, contract: CONTRACT }) },
    { name: 'log', kind: 'read', summary: '앱 로그 최근 줄(앱 로그 창과 같은 내용)',
      args: [{ name: 'n', type: 'number', doc: '줄 수(기본 30, 최대 200)' }],
      returns: 'time · level · src · msg · detail (같은 줄 되풀이는 ×n)',
      handler: async (a) => {
        if (!o.applog || !o.applog.recent) throw fail('not_now', '이 앱은 로그를 읽을 수 없습니다');
        const n = Math.max(1, Math.min(200, Math.round(a.n || 30)));
        return o.applog.recent(n).map((e) => ({ time: e.last || e.time || e.t, level: e.level, src: e.src, msg: e.msg, ...(e.detail ? { detail: e.detail } : {}), ...(e.n > 1 ? { n: e.n } : {}) }));
      } },
  ];
  if (o.show) common.push({ name: 'show', kind: 'free', summary: '오버레이 보이기', handler: async () => { await o.show(); return { shown: true }; } });
  if (o.hide) common.push({ name: 'hide', kind: 'free', summary: '오버레이 숨기기', handler: async () => { await o.hide(); return { shown: false }; } });
  if (o.updates) {
    common.push(
      { name: 'update.check', kind: 'free', summary: '새 판 확인(GitHub, 서명 확인)',
        returns: 'current · available · next · noticeChanged · error',
        handler: async () => { await o.updates.check(); return updateState(); } },
      { name: 'update.apply', kind: 'free', requiresConfirm: true, summary: '새 판 설치 — 앱이 다시 시작해 창구가 잠깐 끊김',
        notes: ['새 판의 이용 안내가 바뀌었으면 사람이 동의해야 함 → needs_user', '응답 뒤 앱이 꺼졌다 새 판으로 켜짐(몇 초~수십 초)'],
        preview: async () => { const s = updateState(); return s.available ? `${s.current} → ${s.next} 설치 후 다시 시작` : '새 판 없음(먼저 update.check)'; },
        handler: async () => {
          const u = o.updates;
          if (u.dev && u.dev()) throw fail('not_now', '개발 버전은 업데이트하지 않습니다');
          let s = updateState();
          if (!s.available) { await u.check(); s = updateState(); }
          if (!s.available) return { ...s, installing: false, why: s.error || '최신 판' };
          if (s.noticeChanged) throw fail('needs_user', `${s.next}의 이용 안내가 바뀌었습니다 — 사람이 화면에서 업데이트하고 동의해야 합니다`, { what: 'notice' });
          if (s.needFull) throw fail('needs_user', '이 판은 전체 설치 파일이 필요합니다 — 사람이 받아 설치', { what: 'full' });
          if (!s.canInstall) throw fail('not_now', '이 사본은 스스로 설치할 수 없습니다(빌드한 설치본만)');
          if (['preparing', 'downloading', 'verifying', 'installing'].includes(s.phase)) throw fail('busy', '이미 업데이트 중');
          setTimeout(() => { Promise.resolve(u.install()).catch(() => {}); }, 300);      // the answer first: install quits the app
          return { ...s, installing: true, restarting: true };
        } },
    );
  }
  function updateState() {
    const m = o.updates.model ? o.updates.model() : {};
    const st = (o.updates.state && o.updates.state()) || {};
    const i = st.info || {};
    return { current: o.version, available: !!i.available, next: i.available ? (i.version || m.next || null) : null, beta: !!i.beta,
      noticeChanged: !!m.noticeChanged, needFull: !!i.needFull, canInstall: m.canInstall !== false, phase: m.phase || null, error: m.error || null };
  }
  const consentOk = () => { try { return o.consent ? o.consent() === true : true; } catch { return false; } };

  const own = new Map();
  for (const d of [...common, ...(o.commands || [])]) own.set(d.name, d);
  const OPEN = new Set(['info', 'log']);        // these answer before the notice is agreed

  // -> { exit, result } | { exit, error, message, ... } - never throws
  async function call(command, input, ctx = {}) {
    const by = String(ctx.by || 'agent').slice(0, 60);
    const def = own.get(command);
    const done = (exit, body) => {
      const r = { exit, app, command, ...body };
      const readOnly = def && def.kind === 'read' && exit === 0;
      if (readOnly) {
        const last = reads.get(command) || 0;
        if (Date.now() - last < 60 * 1000) return r;
        reads.set(command, Date.now());
      }
      const how = exit === 0 ? '끝' : `${body.error}${body.message ? ` — ${body.message}` : ''}`;
      logLine(exit === 0 ? 'info' : 'warn', `${by} · ${command}${def && def.kind === 'paid' ? ' (날개)' : ''}`, `${masked(def, input)}${masked(def, input) ? ' → ' : ''}${how}`);
      return r;
    };
    if (!def) return done(4, { error: 'unknown_command', message: `${o.name}에 없는 명령: ${command}`, commands: [...own.keys()] });
    try {
      if (!OPEN.has(command) && !consentOk()) throw fail('needs_user', '이용 안내에 아직 동의하지 않았습니다 — 사람이 화면에서 동의해야 합니다', { what: 'consent' });
      const args = parseArgs(def, input);
      if (def.kind === 'paid') await paidGate(def, args);
      if (def.requiresConfirm && !ctx.yes) {
        let would = `${command} ${masked(def, input)}`.trim();
        if (def.preview) would = await def.preview(args, { by, yes: false });
        throw fail('needs_yes', '되돌리기 어려운 일입니다 — 사용자에게 묻고 --yes로 다시 보내 주세요', { would });
      }
      const result = await def.handler(args, { by, yes: !!ctx.yes });
      return done(0, { result: result === undefined ? { ok: true } : result, text: textOf(result === undefined ? { ok: true } : result) });
    } catch (e) {
      if (isFail(e)) return done(exitOf(e.code), { error: e.code, message: e.message, ...e.extra });
      return done(2, { error: 'failed', message: String((e && e.message) || e) });
    }
  }
  async function paidGate(def, args) {
    const key = def.budgetArg || 'budget';
    const budget = args[key];
    if (!(Number.isFinite(budget) && budget > 0)) throw fail('no_budget', `날개 예산(--${key})이 필요합니다`);
    let wings = null;
    try { wings = o.wings ? Number(await o.wings()) : null; } catch { wings = null; }
    if (!Number.isFinite(wings)) throw fail('not_now', '지금 정령의 날개 잔액을 읽지 못했습니다(게임 · 커넥터 확인)');
    const max = Math.floor(wings * SHARE);
    if (budget > max) throw fail('over_balance_share', `예산 ${budget}이(가) 지금 잔액 ${wings}의 20%(${max})를 넘습니다`, { requested: budget, wings, max });
  }

  const channel = {
    contract: CONTRACT, app, name: o.name, version: o.version, dev: !!o.dev,
    defs: () => [...own.values()].map(publicDef), call,
  };

  function start() {
    if (server || unregister) return channel;
    const broker = !o.broker && globalThis[HOOK];
    if (broker && broker.contract === CONTRACT) {
      unregister = broker.register(channel);
      return channel;
    }
    server = serve({ program: o.program || app, version: o.version, dev: !!o.dev, dir: o.dir, self: channel, broker: o.broker, log: logLine });
    return channel;
  }
  function stop() {
    if (unregister) { try { unregister(); } catch { /* the host is going */ } unregister = null; }
    if (server) { server.close(); server = null; }
  }
  return { ...channel, start, stop, port: () => (server ? server.port() : null), file: () => (server ? server.file : null) };
}

// ------------------------------------------------------------------ the endpoint (a standalone app, or the host)
// broker (the host only): { addons: () => [{ id, name, installed, enabled, running }], route: (id, command) -> channel |
// null for update.* of an add-on }; add-ons register through globalThis[HOOK]
function serve({ program, version, dev, dir, self, broker, log }) {
  const root = dir || path.join(process.env.APPDATA || '.', 'mobingi-agent');
  const epDir = path.join(root, 'endpoints');
  const token = crypto.randomBytes(32).toString('hex');
  const file = path.join(epDir, `${program}${dev ? '-dev' : ''}-${process.pid}.json`);
  const registered = new Map();         // add-on id -> channel (the host)
  let port = 0;
  let limiter = { t: Date.now(), n: 0 };
  let paidTimes = [];

  if (broker) {
    globalThis[HOOK] = {
      contract: CONTRACT,
      register(ch) {
        if (!ch || !ch.app || ch.app === self.app) return () => {};
        if (broker.canRegister && !broker.canRegister(ch.app)) return () => {};
        registered.set(ch.app, ch);
        return () => { if (registered.get(ch.app) === ch) registered.delete(ch.app); };
      },
    };
  }
  const live = (id) => {
    const ch = registered.get(id);
    if (!ch) return null;
    if (broker && broker.running && !broker.running(id)) { registered.delete(id); return null; }
    return ch;
  };

  function apps() {
    const out = [{ app: self.app, name: self.name, version: self.version, kind: broker ? 'host' : 'standalone', install: dev ? 'dev' : 'installed', running: true }];
    if (broker) {
      for (const a of broker.addons()) {
        const ch = live(a.id);
        out.push({ app: a.id, name: a.name, version: ch ? ch.version : (a.installed || null), kind: 'addon', host: self.app,
          installed: !!a.installed, enabled: !!a.enabled, running: !!ch, update: !!a.update, channel: !!ch });
      }
    }
    return out;
  }
  function target(id) {
    if (!id || id === self.app || id === 'host') return self;
    return live(id);
  }

  async function handle(body) {
    const op = body.op;
    if (body.contract && body.contract !== CONTRACT) return { exit: 5, error: 'contract', message: `창구 계약 ${CONTRACT}판, CLI ${body.contract}판` };
    if (op === 'apps') {
      const list = apps();
      return { exit: 0, result: list, text: list.map((a) => `${a.app} · ${a.name} · ${a.version || '-'} · ${a.kind}${a.install === 'dev' ? ' · 개발' : ''}${a.kind === 'addon' ? ` · ${a.running ? '켜짐' : a.installed ? (a.enabled ? '켜짐(창구 없음)' : '꺼짐') : '설치 안 됨'}${a.update ? ' · 새 판' : ''}` : ''}`).join('\n') };
    }
    const id = body.app;
    const known = apps().find((a) => a.app === id || (id === 'host' && a.kind === 'host'));
    if (!known) return { exit: 4, error: 'unknown_app', message: `이 창구에 없는 앱: ${id}` };
    // an add-on's updates are the host's (it installs them; the add-on's own updater stays quiet inside the host)
    if (broker && known.kind === 'addon' && (body.command === 'update.check' || body.command === 'update.apply')) {
      const cmd = body.command === 'update.check' ? 'addon.check' : 'addon.update';
      return self.call(cmd, { pos: [id] }, { by: body.by, yes: body.yes });
    }
    const ch = target(id);
    if (!ch) {
      const why = known.installed ? (known.enabled ? '켜져 있지만 창구가 없습니다(이 판에 창구가 없음 · 아직 시작 중)' : '꺼져 있습니다') : '설치되어 있지 않습니다';
      return { exit: 5, error: 'not_running', message: `${known.name}: ${why}`, hint: known.installed ? `mobingi-agent host addon.enable ${id}` : `mobingi-agent host addon.install ${id}` };
    }
    if (op === 'capabilities') return { exit: 0, result: { contract: CONTRACT, app: ch.app, name: ch.name, version: ch.version, commands: ch.defs() } };
    if (op === 'commands') { const d = ch.defs(); return { exit: 0, result: d.map((x) => x.name), text: d.map((x) => `${x.name} · ${x.kind}${x.requiresConfirm ? ' · --yes' : ''} — ${x.summary || ''}`).join('\n') }; }
    if (op === 'doc') {
      const d = ch.defs().find((x) => x.name === body.command);
      if (!d) return { exit: 4, error: 'unknown_command', message: `${ch.name}에 없는 명령: ${body.command}` };
      return { exit: 0, result: d, text: docText(ch.name, d) };
    }
    if (op === 'call') {
      const d = ch.defs().find((x) => x.name === body.command);
      if (d && d.kind === 'paid') {
        const now = Date.now();
        paidTimes = paidTimes.filter((t) => now - t < 60 * 1000);
        if (paidTimes.length >= 6) return { exit: 2, error: 'busy', message: '날개를 쓰는 시작은 1분에 6번까지' };
        paidTimes.push(now);
      }
      return ch.call(body.command, { pos: body.pos || [], named: body.named || {} }, { by: body.by, yes: !!body.yes });
    }
    return { exit: 2, error: 'bad_args', message: `모르는 요청: ${op}` };
  }

  const srv = http.createServer((req, res) => {
    const send = (status, obj) => {
      const s = JSON.stringify(obj);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s), 'Cache-Control': 'no-store' });
      res.end(s);
    };
    const refuse = (status, why) => { log('warn', '창구 요청 거절', why); send(status, { exit: 5, error: 'refused', message: why }); };
    const ra = req.socket.remoteAddress || '';
    if (!/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(ra)) { req.destroy(); return; }
    if (req.headers.origin) return refuse(403, 'Origin 머리가 있는 요청(브라우저)');
    if ((req.headers.host || '') !== `127.0.0.1:${port}`) return refuse(403, 'Host가 맞지 않음');
    if (req.method !== 'POST' || req.url !== '/v1') return refuse(404, `${req.method} ${req.url}`);
    if (req.headers['x-mobingi-agent'] !== '1') return refuse(403, 'X-Mobingi-Agent 머리 없음');
    const auth = String(req.headers.authorization || '');
    const given = Buffer.from(auth.startsWith('Bearer ') ? auth.slice(7) : '');
    const want = Buffer.from(token);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return refuse(401, '토큰이 맞지 않음');
    const now = Date.now();
    if (now - limiter.t > 1000) limiter = { t: now, n: 0 };
    if (++limiter.n > 20) { send(429, { exit: 2, error: 'busy', message: '요청이 너무 잦습니다(초당 20)' }); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { req.destroy(); return; } chunks.push(c); });
    req.on('end', async () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { send(400, { exit: 2, error: 'bad_args', message: 'JSON이 아님' }); return; }
      let r;
      try { r = await handle(body); } catch (e) { r = { exit: 2, error: 'failed', message: String((e && e.message) || e) }; }
      if (r.text === undefined && r.exit !== 0) r.text = `${r.error}: ${r.message || ''}`;
      if (r.text === undefined) r.text = textOf(r.result);
      send(200, { contract: CONTRACT, ...r });
    });
  });
  // an install or an update answers when it is done (minutes): no request timeout - the CLI waits up to 15 min
  srv.requestTimeout = 0;
  srv.timeout = 0;
  srv.listen(0, '127.0.0.1', () => {
    port = srv.address().port;
    try {
      fs.mkdirSync(epDir, { recursive: true });
      // the files of programs that are gone (no clean exit): removed
      for (const f of fs.readdirSync(epDir)) {
        const m = /-(\d+)\.json$/.exec(f);
        if (!m || Number(m[1]) === process.pid) continue;
        try { process.kill(Number(m[1]), 0); } catch (e) { if (e && e.code === 'ESRCH') { try { fs.unlinkSync(path.join(epDir, f)); } catch { /* another one did */ } } }
      }
      fs.writeFileSync(file, JSON.stringify({ contract: CONTRACT, program, kind: broker ? 'host' : 'standalone', install: dev ? 'dev' : 'installed',
        version, pid: process.pid, port, token, started: new Date().toISOString() }, null, 1), { mode: 0o600 });
    } catch (e) { log('warn', '창구 파일을 쓰지 못함', String(e.message || e)); }
  });
  const removeFile = () => { try { fs.unlinkSync(file); } catch { /* gone */ } };
  process.once('exit', removeFile);
  return {
    file, port: () => port, registered,
    close() { removeFile(); srv.close(); if (broker && globalThis[HOOK] && globalThis[HOOK].contract === CONTRACT) delete globalThis[HOOK]; },
  };
}

module.exports = { create, fail, exitOf, textOf, parseArgs, masked, CONTRACT, EXIT, SHARE, HOOK };
