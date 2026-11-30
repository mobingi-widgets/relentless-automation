// autostart.js - 부팅 시 자동 실행 [네 | 아니오] (user 2026-11-28; same copy in both overlays, default 아니오).
// A Windows login item through Electron (HKCU\...\Run - no administrator), under each program's own value name
// so the two never touch each other's. It starts the program with FLAG: a quiet start (nogame.js - hidden
// until the game window shows, with 숨김 set).
// - Only an installed copy registers (installed(): the built exe / a copy without .git). A source copy shares
//   the settings file with the installed one and must never write the login item.
// - The state shown is the real one: Windows 설정 → 시작 앱 (or Task Manager) can turn the entry off, and then
//   the menu says so instead of 네. A start leaves that choice alone: it never turns an entry Windows
//   turned off back on (only the user's click here does).
// - Every start syncs: on -> registered again when the path or arguments changed (the folder moved, a new
//   install); off -> an entry pointing at this program is removed.
// - An update restarts the same exe, so the entry stays right.
// - Every write is read back (user 2026-11-28): Electron's setLoginItemSettings returns nothing on Windows and a
//   refused write (security software guarding the Run key, a company / school policy) fails silently. Our
//   entry (this name, this exe, these arguments) must be there after 네 and gone after 아니오 - Windows "off"
//   (시작 앱) is not a failure. A failed 네 leaves the setting at 아니오, so the menu shows the truth and no start
//   retries it silently; onFail says it (the bubble under the ☰). A start whose 네 no longer sticks does the same,
//   once. Reinstalling elsewhere would not help, so FAIL does not suggest it.
// - Inside 모빙기 애드온 (an add-on - user 2026-12-01): the host starts with Windows or not, the add-ons with it; an
//   add-on has no login item of its own. The host says so through login.get (its scoped app: viaHost, openAtLogin =
//   the host's own setting): the button is greyed - dim green while the host starts with Windows - its tip says the
//   host's setting is followed; sync() and set() write nothing, change no setting and say nothing.
// create({ name, installed(), exe(), args() (more arguments before FLAG, e.g. the app folder - bare), want(),
//   save(on), onFail(kind: 'add' | 'remove', text), login: { get(opts), set(opts) } (app.getLoginItemSettings /
//   setLoginItemSettings; a stand-in in tests - never the real registry) }) -> { sync(), set(on), state(), button() }
'use strict';

const FLAG = '--autostart';
const quiet = (argv) => (argv || []).includes(FLAG);
const unq = (s) => String(s || '').replace(/^"(.*)"$/, '$1');
const samePath = (a, b) => unq(a).replace(/\//g, '\\').toLowerCase() === unq(b).replace(/\//g, '\\').toLowerCase();
// args() are given bare - Electron quotes each one itself (AddQuoteForArg) and hands them back parsed, so they
// compare as they are: an entry whose arguments carry literal quotes (a wrong one) is written again
const sameArgs = (a, b) => (a || []).join('\u0001') === (b || []).join('\u0001');
// What Electron reports of an entry's arguments (launchItems[].args) is Chromium's CommandLine::GetArgs: the
// switches are not among them - "--x", "-x", "/x" on Windows, wherever they stand, until a "--" (which goes too).
// So FLAG never shows: 1.13.0 / 1.9.0 compared with it and took every good write for a failure (2026-11-28 -
// the entry was there, the setting went back to 아니오, the next start removed it). The entry is ours (our name,
// this exe), written by Electron from our arguments: compare what can be seen, the plain arguments.
function plainArgs(list) {
  const out = [];
  let switches = true;
  for (const raw of list || []) {
    const a = String(raw).trim();
    if (switches && a === '--') { switches = false; continue; }
    if (switches && /^(--|-|\/)./.test(a)) continue;
    out.push(a);
  }
  return out;
}
// what the bubble says when a write did not stick (two short lines)
// the tip inside 모빙기 애드온 (user's words, 2026-12-01)
const HOST_TIP = {
  on: '모빙기 애드온 통합 설정을 따릅니다.\n모빙기 애드온이 자동으로 켜지도록 설정되어 있습니다.',
  off: '모빙기 애드온 통합 설정을 따릅니다.\n모빙기 애드온이 자동으로 켜지지 않도록 설정되어 있습니다.',
};
const FAIL = {
  add: '시작 프로그램에 등록하지 못했습니다\n보안 프로그램이나 PC 정책이 막았을 수 있습니다',
  remove: '시작 프로그램에서 지우지 못했습니다\n보안 프로그램이나 PC 정책이 막았을 수 있습니다',
};

function create(o) {
  const args = () => [...(o.args ? o.args() : []), FLAG];
  const opts = () => ({ path: o.exe(), args: args() });
  const seen = () => plainArgs(args());           // what Electron will report of our entry
  // this program's entry: by its name among the entries that start this exe (Electron lists only those)
  function item() {
    let s;
    try { s = o.login.get(opts()); } catch { return null; }
    const list = (s && s.launchItems) || [];
    const it = list.find((x) => String(x.name || '').toLowerCase() === o.name.toLowerCase() && samePath(x.path, o.exe()));
    if (it) return { args: it.args || [], enabled: it.enabled !== false };
    // (no launchItems in this Electron: the summary flags, for this exe with these arguments)
    if (!s || !s.launchItems) return s && s.openAtLogin ? { args: seen(), enabled: s.executableWillLaunchAtLogin !== false } : null;
    return null;
  }
  // -> did it stick? (read back: our entry there with these arguments / gone; Windows "off" does not count)
  const write = (on, enabled) => {
    try { o.login.set({ ...opts(), name: o.name, openAtLogin: on, ...(on ? { enabled } : {}) }); } catch { /* read back below */ }
    const it = item();
    return on ? !!it && sameArgs(it.args, seen()) : !it;
  };
  const fail = (kind) => { if (o.onFail) o.onFail(kind, FAIL[kind]); };
  // run inside 모빙기 애드온: { on } - the host's setting (its scoped app's login items say viaHost); else null
  function host() {
    let s;
    try { s = o.login.get(opts()); } catch { return null; }
    return s && s.viaHost ? { on: !!s.openAtLogin } : null;
  }
  // at start: the entry as the setting says, at this exe's path; a Windows "off" is kept
  function sync() {
    if (host()) return 'host';           // (the host's business: nothing written, the setting untouched, nothing said)
    if (!o.installed()) return 'source';
    const it = item();
    if (o.want()) {
      if (it && sameArgs(it.args, seen())) return 'kept';
      if (write(true, it ? it.enabled : true)) return 'registered';
      o.save(false);                     // no silent retry at every start; the menu shows 아니오
      fail('add');
      return 'failed';
    }
    if (it) {
      if (write(false)) return 'removed';
      fail('remove');
      return 'failed';
    }
    return 'none';
  }
  // the user's click: on also turns back on an entry Windows had turned off. -> did it stick? (the ☰ menu
  // closes on a failure, so the bubble under it shows)
  function set(on) {
    if (host()) return true;              // (greyed in the menu; the tray's line too - nothing to do)
    o.save(!!on);
    if (!o.installed()) return true;
    if (write(!!on, true)) return true;
    if (on) o.save(false);
    fail(on ? 'add' : 'remove');
    return false;
  }
  // 'on' | 'off' | 'windows-off' (on here, turned off in Windows) | 'source' (not an installed copy) |
  // 'host-on' | 'host-off' (inside 모빙기 애드온: the host's setting)
  function state() {
    const h = host();
    if (h) return h.on ? 'host-on' : 'host-off';
    if (!o.installed()) return 'source';
    const it = item();
    if (!it) return 'off';
    return it.enabled ? 'on' : 'windows-off';
  }
  // the ☰ icon bar's button (the tray gets it through ctxmenu.toNative: a 네 / 아니오 submenu)
  function button() {
    const s = state();
    // inside 모빙기 애드온: greyed, dim green while the host starts with Windows; the tip says whose setting it is
    if (s === 'host-on' || s === 'host-off') {
      return { id: 'autostart', icon: 'boot', label: '부팅 시 자동 실행', tip: HOST_TIP[s === 'host-on' ? 'on' : 'off'], disabled: true, on: s === 'host-on' };
    }
    const on = s === 'on';
    const tip = s === 'source' ? '부팅 시 자동 실행 · 설치한 앱에서만'
      : s === 'windows-off' ? '부팅 시 자동 실행: Windows 설정에서 꺼짐 · 누르면 다시 켬'
        : `부팅 시 자동 실행: ${on ? '네 · 누르면 아니오' : '아니오 · 누르면 네'}`;
    // (a source copy: greyed, no choices - the tray's line greyed as well)
    if (s === 'source') return { id: 'autostart', icon: 'boot', label: '부팅 시 자동 실행', tip, disabled: true };
    return { id: 'autostart', icon: 'boot', label: '부팅 시 자동 실행', tip, on,
      options: [['off', '아니오'], ['on', '네']].map(([id, label]) => ({ id, label, on: (id === 'on') === on })) };
  }
  return { sync, set, state, button };
}

module.exports = { create, FLAG, quiet, FAIL, HOST_TIP, plainArgs };
