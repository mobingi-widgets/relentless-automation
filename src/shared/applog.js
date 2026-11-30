// applog.js - the app log (user 2026-11-29): a toast says one plain line ("게임과의 연결이 끊겼습니다"), and what went
// wrong in full - the error text, codes, the last lines a process printed - goes here, to be read in the ☰ → 앱 로그
// card (applog-ui.js) or copied for someone who helps. Same copy in both overlays.
//
// Where: <the app's settings folder>\logs\YYYY-MM-DD.jsonl - one file a day, one JSON object a line, outside the
// program folder (an update keeps it). Files older than 30 days go at start and once a day. A day file stops at a
// size cap (a line says so). The same line again (level, source, summary, detail) is not written again: it is
// counted, and the count goes out as a short "rep" line now and then (an error every 5 s is one entry ×N).
// The file may be handed to someone else: the Windows user name never goes in (the home folder -> ~, any
// <drive>:\Users\<name> -> <drive>:\Users\~, the name itself -> ~). What a caller writes must hold no personal data
// either (the scanner: no nick, code, IP or title - post numbers and status codes only; the widget: no character name).
// A developer's copy (a git checkout) shares the settings folder with the installed copy: its lines say dev.
//
//   const log = require('./applog').create({ dir, app, version, dev })
//   const e = log.log('warn', '게임 연결', '게임과의 연결이 끊겼습니다', 'get_quests -> exit 5 (…)')   -> { id, … } | null
//   log.recent(200) -> entries, newest first, repeats merged ({ …, n, last })     log.text(entries) -> plain text to copy
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const KEEP_DAYS = 30;
const MAX_BYTES = 1024 * 1024;              // a day's file; past it one line says so and the day is done
const REP_SLACK = 64 * 1024;                // room left for the repeat counts after the cap
const FLUSH_MS = 10 * 60 * 1000;            // repeat counts are written at least this often
const DETAIL_MAX = 4000;
const LEVELS = { info: '정보', warn: '경고', error: '오류' };
const FILE = /^(\d{4})-(\d{2})-(\d{2})\.jsonl$/;

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const stamp = (ms) => { const d = new Date(ms); return `${dayOf(ms)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

// The Windows user name out of a text: the home folder -> ~, any <drive>:\Users\<name> (either slash) -> …\Users\~,
// and the name on its own (3+ letters, not inside a longer word) -> ~.
function redactor(home = os.homedir(), user = (() => { try { return os.userInfo().username; } catch { return ''; } })()) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rules = [];
  if (home) {
    const forms = new Set([home, home.replace(/\\/g, '/'), home.replace(/\//g, '\\'), home.replace(/\\/g, '\\\\')]);
    for (const f of [...forms].sort((a, b) => b.length - a.length)) rules.push([new RegExp(esc(f), 'gi'), '~']);
  }
  rules.push([/([A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/))(?!~(?:[\\/]|$))[^\\/:*?"<>|\r\n]+/gi, '$1~']);
  if (user && user.length >= 3) rules.push([new RegExp(`(^|[^\\p{L}\\p{N}_])${esc(user)}(?=$|[^\\p{L}\\p{N}_])`, 'giu'), '$1~']);
  return (s) => {
    let out = String(s == null ? '' : s);
    for (const [re, to] of rules) out = out.replace(re, to);
    return out;
  };
}

// o: { dir, app, version, dev?, now?() (tests), keepDays?, maxBytes?, home?, user? (tests: the name to hide) }
function create(o) {
  const dir = o.dir;
  const now = o.now || Date.now;
  const keepDays = o.keepDays || KEEP_DAYS;
  const maxBytes = o.maxBytes || MAX_BYTES;
  const redact = redactor(o.home !== undefined ? o.home : os.homedir(), o.user !== undefined ? o.user : undefined);
  let seq = 0;
  let today = null;                         // { day, file, size, capped }
  const seen = new Map();                   // key -> { id, n, written (n already in the file), last, day }
  let lastPrune = '';

  function ensureDir() { try { fs.mkdirSync(dir, { recursive: true }); return true; } catch { return false; } }
  function open(ms) {
    const d = dayOf(ms);
    if (today && today.day === d) return today;
    flush();                                // the old day's counts into the old day's file
    seen.clear();
    const file = path.join(dir, `${d}.jsonl`);
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* new */ }
    today = { day: d, file, size, capped: size >= maxBytes };
    if (lastPrune !== d) prune();
    return today;
  }
  function write(f, obj, limit) {
    const line = `${JSON.stringify(obj)}\n`;
    const bytes = Buffer.byteLength(line);
    if (f.size + bytes > limit) return false;
    try { fs.appendFileSync(f.file, line); f.size += bytes; return true; } catch { return false; }
  }
  // the counts not yet in the file
  function flush() {
    if (!today) return;
    for (const s of seen.values()) {
      if (s.n > s.written && s.day === today.day && write(today, { rep: s.id, n: s.n, last: stamp(s.last) }, maxBytes + REP_SLACK)) s.written = s.n;
    }
  }
  const timer = setInterval(() => { flush(); if (today && dayOf(now()) !== today.day) open(now()); }, FLUSH_MS);
  if (timer.unref) timer.unref();

  function log(level, src, msg, detail) {
    if (!LEVELS[level]) level = 'info';
    if (!ensureDir()) return null;
    const ms = now();
    const f = open(ms);
    const entry = { id: `${ms.toString(36)}-${(seq++).toString(36)}`, t: stamp(ms), level, src: redact(src).slice(0, 40), msg: redact(msg).slice(0, 200) };
    if (detail != null && detail !== '') entry.detail = redact(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, DETAIL_MAX);
    if (o.dev) entry.dev = true;
    const key = [entry.level, entry.src, entry.msg, entry.detail || ''].join('\u0001');
    const s = seen.get(key);
    if (s && s.day === f.day) {
      s.n += 1;
      s.last = ms;
      return { ...s.entry, n: s.n, last: stamp(ms) };
    }
    if (f.capped) return null;
    if (!write(f, { ...entry, app: o.app, v: o.version }, maxBytes)) {
      if (!f.capped) { f.capped = true; write(f, { t: stamp(ms), level: 'warn', src: '앱 로그', msg: '오늘 기록이 용량을 넘어 이후 줄은 남기지 않습니다', cap: true }, maxBytes + REP_SLACK); }
      return null;
    }
    if (seen.size > 200) seen.delete(seen.keys().next().value);
    seen.set(key, { id: entry.id, n: 1, written: 1, last: ms, day: f.day, entry });
    return entry;
  }

  // files past keepDays (by the date in the name - a copied file keeps its day)
  function prune() {
    lastPrune = dayOf(now());
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return 0; }
    const cut = new Date(now());
    cut.setHours(0, 0, 0, 0);
    cut.setDate(cut.getDate() - keepDays);
    let n = 0;
    for (const name of names) {
      const m = FILE.exec(name);
      if (!m) continue;
      if (new Date(+m[1], +m[2] - 1, +m[3]).getTime() < cut.getTime()) {
        try { fs.unlinkSync(path.join(dir, name)); n++; } catch { /* in use: next time */ }
      }
    }
    return n;
  }

  // the newest entries first, repeats merged in (the counts in memory too)
  function recent(limit = 200) {
    flush();
    let names = [];
    try { names = fs.readdirSync(dir).filter((x) => FILE.test(x)).sort().reverse(); } catch { return []; }
    const out = [];
    for (const name of names) {
      let lines = [];
      try { lines = fs.readFileSync(path.join(dir, name), 'utf8').split('\n'); } catch { continue; }
      const byId = new Map();
      const list = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        let x;
        try { x = JSON.parse(line); } catch { continue; }
        if (x.rep) {
          const e = byId.get(x.rep);
          if (e && x.n > (e.n || 1)) { e.n = x.n; e.last = x.last; }
          continue;
        }
        const e = { id: x.id || `${name}:${list.length}`, t: x.t, level: x.level, src: x.src, msg: x.msg, detail: x.detail, dev: !!x.dev, cap: !!x.cap, n: 1, last: x.t };
        byId.set(e.id, e);
        list.push(e);
      }
      out.push(...list.reverse());
      if (out.length >= limit) break;
    }
    return out.slice(0, limit);
  }

  function text(entries) {
    const head = `${o.app} ${o.version}${o.dev ? ' (개발 사본)' : ''} · 앱 로그 · ${stamp(now())}`;
    const body = entries.map((e) => {
      const rep = e.n > 1 ? ` ×${e.n} (마지막 ${String(e.last || '').slice(11)})` : '';
      return `${e.t} ${LEVELS[e.level] || e.level} ${e.src} · ${e.msg}${rep}${e.dev ? ' [개발 사본]' : ''}${e.detail ? `\n    ${e.detail.replace(/\n/g, '\n    ')}` : ''}`;
    });
    return [head, ...body].join('\n');
  }

  function close() { flush(); clearInterval(timer); }
  if (ensureDir()) prune();
  return { log, recent, text, prune, flush, close, dir, levels: LEVELS, redact };
}

module.exports = { create, redactor, LEVELS, KEEP_DAYS, MAX_BYTES };
