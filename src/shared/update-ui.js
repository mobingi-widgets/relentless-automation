// update-ui.js - the visible update experience (user, 2026-11-27; flow and wording after
// Scouter Lite's): the overlay shows "새로운 업데이트가 있습니다!" and a dot on the ☰ ->
// an update window (current -> new, release notes, [나중에] [⬇ 업데이트], 이 버전 건너뛰기)
// -> a changed notice (이용 안내) first, if the new version brings one: agree, or stay on
// this version -> "업데이트 다운로드 중" bar (MB / MB (%), speed, time left) -> 서명 확인 ->
// 설치 -> the app restarts by itself (apply-update.ps1). After the restart the new version
// says "x.y.z로 업데이트됨"; if the new version did not start, the old one says it was rolled back.
// Nothing is installed or restarted unless the user presses 업데이트 (they are in the game).
// Shared by both overlays (same copy in each program), with updater.js and consent.js.
'use strict';

const { BrowserWindow, ipcMain, screen, shell, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const updater = require('./updater');
const consent = require('./consent');
const { clearOf } = require('./dock');
const cardwin = require('./cardwin');

const EVERY_MS = 6 * 3600 * 1000;
const W = 400;

function create(o) {
  // o: { dir (the program's assets/ - icon.png for the notice window), repo, app, version, title, userData, canInstall(), stageRoot(), installOpts() -> {appDir, keep,
  //      launch, launchArgs, launchCwd}, previousDir(), cfg(), saveCfg(patch), near() -> DIP rect | null,
  //      page(msg), quit(), zoom() (optional: the overlay's text zoom - the window follows it),
  //      avoid() -> DIP rects (optional: the overlays - this program's and the others' - to stay clear of),
  //      dev() (optional: this is a developer's copy - a git checkout) }
  // A developer's copy has no updates at all (user 2026-11-29: it may be run as the user's own overlay, and a
  // source copy must never take an update): no check, no timer, no window, nothing written to the settings it
  // shares with the installed copy (베타 · 건너뛰기 · 자동 · after-update notes); its ☰ line says 개발 버전입니다,
  // greyed. updater.handOver and the swap script refuse a .git folder as well.
  const dev = !!(o.dev && o.dev());
  const st = { info: null, error: '', at: 0, checking: false, phase: 'idle', progress: null, tampered: false };
  let win = null;
  let winH = 200;
  let moved = false;         // the user dragged it by its title line: it stays there
  let through = null;        // cardwin.clickThrough: the shadow's margin passes the mouse
  let timer = null;
  const okFile = path.join(o.userData, 'update-ok.json');
  const logFile = path.join(o.userData, 'update.log');
  const cfg = () => o.cfg() || {};
  const firstLine = (notes) => (String(notes || '').split('\n').map((s) => s.replace(/^[-*]\s*/, '').replace(/\*\*/g, '').trim()).find(Boolean) || '');
  const busy = () => ['preparing', 'downloading', 'verifying', 'installing'].includes(st.phase);
  const noticeChanged = () => !!(st.info && st.info.notice && (cfg().notice || 0) < st.info.notice.version);

  // ------------------------------------------------------------------ state out
  function pageState() {
    const i = st.info;
    const v = i && i.available ? i.version : null;
    o.page({
      type: 'update', version: v, beta: !!(v && i.beta),
      // the bubble under the ☰: not for a skipped version, nor while it is being fetched / installed
      pill: !!(v && cfg().skipVersion !== v && cfg().noticeDeclined !== (i.notice && i.notice.version) && !busy()),
    });
  }
  function model() {
    const i = st.info || {};
    return {
      phase: st.phase, current: o.version, next: i.version || '', notes: i.notes || '', needFull: !!i.needFull,
      fullMb: i.full ? Math.round(i.full.size / 1e6) : 0, noticeChanged: noticeChanged(),
      canInstall: st.demo || o.canInstall(), progress: st.progress, error: st.error, tampered: st.tampered, title: o.title,
      beta: !!i.beta,                     // a pre-release (베타 받기): the window marks it
    };
  }
  let lastBusy = false;
  function send() {
    if (win && !win.isDestroyed()) win.webContents.send('update', model());
    if (busy() !== lastBusy) { lastBusy = busy(); pageState(); }      // the bubble hides while busy
  }

  // ------------------------------------------------------------------- the window
  // the same text size as the overlay (its zoom: game window size x 글자 작게/중간/크게)
  const zoom = () => { const z = o.zoom ? Number(o.zoom()) : 1; return z > 0.3 && z < 4 ? z : 1; };
  // Over the game window, a third down - clear of the overlays (o.avoid: ours and the other
  // program's; 1.9.2 / 1.6.2, it went under them); within the screen's work area, not the game
  // window's (a small windowed game cut its bottom off). Its height follows the page (update.js
  // reports the card's whole height whenever it changes); taller than the screen, its notes scroll.
  // Once the user has dragged it by its title line, only its size changes.
  // (2026-11-28) the card has room for its whole shadow now (cardwin.js): the placing below is the same as before,
  // on the rect the window had then (the card and 6 px around it, 14 in height - update.js), and the window is
  // that card plus its margin - so the card lands where it did
  const frameToWin = (f, z) => cardwin.toWindow({ x: f.x + 6 * z, y: f.y + 6 * z, width: f.width - 12 * z, height: f.height - 14 * z }, z);
  const winToFrame = (b, z) => { const c = cardwin.toCard(b, z); return { x: c.x - 6 * z, y: c.y - 6 * z, width: c.width + 12 * z, height: c.height + 14 * z }; };
  function placeWin() {
    if (!win || win.isDestroyed()) return;
    const z = zoom();
    if (Math.abs(win.webContents.getZoomFactor() - z) > 0.001) win.webContents.setZoomFactor(z);
    const g = o.near() || screen.getPrimaryDisplay().workArea;
    const a = screen.getDisplayMatching(g).workArea;
    const w = Math.min(Math.round(W * z), a.width - 20);
    const h = Math.min(Math.round(winH * z), a.height - 20);
    const inArea = (x, y) => ({ x: Math.round(Math.max(a.x + 10, Math.min(x, a.x + a.width - w - 10))),
      y: Math.round(Math.max(a.y + 10, Math.min(y, a.y + a.height - h - 10))), width: w, height: h });
    if (moved) { const f = winToFrame(win.getBounds(), z); win.setBounds(frameToWin(inArea(f.x, f.y), z)); return; }
    const want = inArea(g.x + (g.width - w) / 2, g.y + Math.max(10, (g.height - h) / 3));
    win.setBounds(frameToWin(clearOf(want, o.avoid ? o.avoid() : [], a), z));
  }
  // the overlay raises itself every 2 s (main.js raise); this, right after, keeps the window
  // above it (as the 차단·메모 window). -> whether it is up
  function keepTop() {
    let up = false;
    for (const w of [win, betaWin]) {
      if (!w || w.isDestroyed() || !w.isVisible()) continue;
      w.setAlwaysOnTop(true, 'screen-saver');
      w.moveTop();
      up = true;
    }
    return up;
  }
  function openWindow() {
    if (win && !win.isDestroyed()) { send(); win.moveTop(); return; }
    const first = frameToWin({ x: 0, y: 0, width: W, height: winH }, 1);
    win = new BrowserWindow({
      width: first.width, height: first.height, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, minimizable: false, maximizable: false, skipTaskbar: true, alwaysOnTop: true, title: `${o.title} 업데이트`,
      webPreferences: { preload: path.join(__dirname, 'update-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    through = cardwin.clickThrough(win, { zoom });     // the mouse over the shadow goes to the game
    moved = false;
    win.on('will-move', () => { moved = true; });     // (only a move by the user, not setBounds)
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.loadFile(path.join(__dirname, 'update.html'));
    win.webContents.on('did-finish-load', () => { send(); placeWin(); win.showInactive(); });   // never takes the keyboard by itself
    win.on('closed', () => { win = null; if (!busy() && st.phase !== 'installing') st.phase = 'idle'; });
  }
  function closeWindow() { if (win && !win.isDestroyed()) win.close(); }

  ipcMain.on('update-ui', async (e, action, arg) => {
    if (!win || e.sender !== win.webContents) return;
    if (action === 'height') { winH = Math.max(120, Math.ceil(Number(arg) || 0)); placeWin(); return; }
    if (action === 'hold') { if (through) through.hold(arg); return; }      // a button held on the card
    if (action === 'later' || action === 'close') { closeWindow(); return; }
    if (action === 'page' && st.info) { shell.openExternal(st.info.page); return; }
    if (action === 'skip' && st.info) { o.saveCfg({ skipVersion: st.info.version }); pageState(); closeWindow(); return; }
    if (action === 'update' || action === 'retry') install();
  });

  // ------------------------------------------------------------------ 베타 받기 card
  // What a beta means, then 취소 / 동의하고 켜기 (user 2026-11-28). A card like the update window: over the game a
  // third down, clear of the overlays, kept above them, its shadow passing the mouse (cardwin.js). Closed = 취소.
  let betaWin = null;
  let betaH = 220;
  let betaThrough = null;
  const BETA_W = 380;
  function placeBeta() {
    if (!betaWin || betaWin.isDestroyed()) return;
    const z = zoom();
    if (Math.abs(betaWin.webContents.getZoomFactor() - z) > 0.001) betaWin.webContents.setZoomFactor(z);
    const g = o.near() || screen.getPrimaryDisplay().workArea;
    const a = screen.getDisplayMatching(g).workArea;
    const w = Math.min(Math.round(BETA_W * z), a.width - 20);
    const h = Math.min(Math.round(betaH * z), a.height - 20);
    const want = { x: Math.round(Math.max(a.x + 10, Math.min(g.x + (g.width - w) / 2, a.x + a.width - w - 10))),
      y: Math.round(Math.max(a.y + 10, Math.min(g.y + Math.max(10, (g.height - h) / 3), a.y + a.height - h - 10))), width: w, height: h };
    betaWin.setBounds(cardwin.toWindow(clearOf(want, o.avoid ? o.avoid() : [], a), z));
  }
  function betaCard() {
    if (betaWin && !betaWin.isDestroyed()) { betaWin.moveTop(); return; }
    const first = cardwin.toWindow({ x: 0, y: 0, width: BETA_W, height: betaH }, 1);
    betaWin = new BrowserWindow({
      width: first.width, height: first.height, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, minimizable: false, maximizable: false, skipTaskbar: true, alwaysOnTop: true, title: `${o.title} 베타 받기`,
      webPreferences: { preload: path.join(__dirname, 'update-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    betaWin.setAlwaysOnTop(true, 'screen-saver');
    betaThrough = cardwin.clickThrough(betaWin, { zoom });
    betaWin.webContents.on('will-navigate', (e) => e.preventDefault());
    betaWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    betaWin.loadFile(path.join(__dirname, 'beta.html'));
    betaWin.webContents.on('did-finish-load', () => { placeBeta(); betaWin.showInactive(); });
    betaWin.on('closed', () => { betaWin = null; betaThrough = null; });
  }
  function betaAnswer(yes) {
    if (yes) {
      o.saveCfg({ beta: true, betaAt: new Date().toISOString() });
      check();                             // a beta now on offer shows as any new version does
    }
    if (betaWin && !betaWin.isDestroyed()) betaWin.close();
  }
  ipcMain.on('update-ui', (e, action, arg) => {
    if (!betaWin || betaWin.isDestroyed() || e.sender !== betaWin.webContents) return;
    if (action === 'height') { betaH = Math.max(100, Math.ceil(Number(arg) || 0)); placeBeta(); return; }
    if (action === 'hold') { if (betaThrough) betaThrough.hold(arg); return; }
    if (action === 'beta') betaAnswer(arg === true);
  });

  // ------------------------------------------------------------------- checking
  // A manual check always answers (user, 2026-11-27: 1.3.0's "지금 확인" said nothing): a click
  // during a running check gets that check's answer, one during a download sees the window.
  async function check({ manual = false } = {}) {
    if (dev) return;
    if (busy()) { if (manual) openWindow(); return; }
    if (st.checking) { if (manual) st.manualWaiting = true; return; }
    st.checking = true;
    try {
      st.info = await updater.check({ repo: o.repo, app: o.app, version: o.version, lastRepo: cfg().feedRepo, beta: cfg().beta === true });
      st.error = '';
      // found somewhere else through the directory (feeds/apps.json): look there first next time
      const found = st.info && st.info.repo;
      if (found && (found === o.repo ? cfg().feedRepo : found !== cfg().feedRepo)) o.saveCfg({ feedRepo: found === o.repo ? null : found });
    } catch (e) {
      st.error = String((e && e.message) || e);
    } finally {
      st.checking = false;
      st.at = Date.now();
    }
    pageState();
    if (!manual && !st.manualWaiting) return;
    st.manualWaiting = false;
    if (st.error) o.page({ type: 'update-toast', level: 'warn', text: `업데이트 확인 실패: ${st.error}` });
    else if (st.info && st.info.available) { st.phase = 'available'; openWindow(); }
    else o.page({ type: 'update-toast', level: 'info', text: st.info && st.info.none ? '아직 나온 릴리스가 없습니다' : '최신 버전입니다' });
  }

  function start() {
    if (dev || cfg().autoCheck === false) return;
    setTimeout(() => check(), 12 * 1000);
    clearInterval(timer);
    timer = setInterval(() => { if (cfg().autoCheck !== false) check(); }, EVERY_MS);
  }

  function show() {                      // the overlay's pill or the ☰ menu: open the window
    if (dev) return;
    if (!st.info || !st.info.available) { check({ manual: true }); return; }
    if (!busy()) st.phase = 'available';
    openWindow();
  }

  // -------------------------------------------------------------------- install
  async function install() {
    const i = st.info;
    if (dev || !i || !i.available || busy()) return;
    if (i.needFull) { shell.openExternal(i.page); return; }
    if (!o.canInstall()) return;
    st.error = '';
    st.tampered = false;
    if (noticeChanged()) {
      // the new version's notice first: agreed -> go on; not agreed -> stay on this version
      st.phase = 'notice';
      send();
      let answer = false;
      try {
        const dir = await updater.fetchNotice(i, path.join(o.stageRoot(), 'notice'));
        answer = await consent.ask({ dir, title: `${o.title} — 바뀐 이용 안내`, mode: 'update', iconDir: o.dir, zoom: zoom(), avoid: o.avoid, near: o.near, seen: cfg().notice || 0 });
      } catch (e) {
        st.phase = 'error';
        st.error = String((e && e.message) || e);
        st.tampered = !!(e && e.tampered);
        send();
        return;
      }
      if (answer !== true) {
        o.saveCfg({ noticeDeclined: i.notice.version });
        st.phase = 'kept';
        pageState();
        send();
        return;
      }
      o.saveCfg({ notice: i.notice.version, noticeAt: new Date().toISOString(), noticeDeclined: null });
      pageState();
    }
    st.phase = 'preparing';
    st.progress = null;
    send();
    const t0 = Date.now();
    let last = { t: t0, r: 0 };
    let speed = 0;
    let lastSend = 0;
    try {
      const staged = await updater.stage(i, o.stageRoot(), (r, total) => {
        if (r === -1) { st.phase = 'verifying'; send(); return; }
        const now = Date.now();
        if (now - last.t >= 250) {          // bytes/s, smoothed
          const v = ((r - last.r) * 1000) / (now - last.t);
          speed = speed ? speed * 0.7 + v * 0.3 : v;
          last = { t: now, r };
        }
        st.phase = 'downloading';
        st.progress = { received: r, total, speed, eta: speed && total ? (total - r) / speed : null };
        if (now - lastSend > 80 || r === total) { lastSend = now; send(); }
      });
      // asked again right before installing: the notice of this version is agreed
      if (i.notice && (cfg().notice || 0) < i.notice.version) throw new Error('이용 안내에 동의하지 않아 설치하지 않음');
      await installStaged(staged, i);
    } catch (e) {
      st.phase = 'error';
      st.error = String((e && e.message) || e);
      st.tampered = !!(e && e.tampered);
      send();
    }
  }

  // Hand over to the swap script and quit - only once it is running (updater.handOver waits for
  // its "started" file). If it does not start, this throws and the app stays on this version,
  // showing the error: the user never has to start a quit app again by hand (1.6.0 / 1.4.2).
  async function installStaged(staged, i) {
    st.phase = 'installing';
    send();
    await updater.handOver(staged, i, { ...o.installOpts(), okFile, logFile });
    o.saveCfg({ updatedTo: i.version, updatedFrom: o.version, updatedNote: firstLine(i.notes) });
    setTimeout(() => o.quit(), 400);     // the window shows "다시 시작합니다" a moment
  }

  // ------------------------------------------------------------- after a restart
  // The version that starts after an update says how it went (the update left a note in cfg).
  function afterStart() {
    const c = cfg();
    if (dev || !c.updatedTo) return;      // (the installed copy's note: it is that copy's to say and clear)
    if (c.updatedTo === o.version) {
      o.page({ type: 'update-toast', level: 'info', sec: 8, text: `${o.version}으로 업데이트됨${c.updatedNote ? ` — ${c.updatedNote}` : ''}` });
    } else {
      o.page({ type: 'update-toast', level: 'warn', sec: 12, text: `업데이트(${c.updatedTo})가 제대로 시작하지 않아 이전 버전(${o.version})으로 되돌렸습니다` });
    }
    o.saveCfg({ updatedTo: null, updatedFrom: null, updatedNote: null });
    updater.markHealthy(okFile, o.version);
  }

  // Back to the version kept aside (start guard: the notice of this version was not agreed).
  // This version may not run without that agreement, so it quits either way; if the swap script
  // does not start, it says so first.
  async function rollback() {
    if (dev) { setTimeout(() => o.quit(), 300); return; }
    try {
      const prev = o.previousDir();
      const pkg = JSON.parse(fs.readFileSync(path.join(prev, 'package.json'), 'utf8'));
      const dir = path.join(o.stageRoot(), 'rollback');
      fs.mkdirSync(dir, { recursive: true });
      o.saveCfg({ updatedTo: null });
      await updater.handOver({ dir, files: prev }, { version: pkg.version },
        { ...o.installOpts(), okFile, logFile, backupDir: path.join(o.stageRoot(), `declined-${o.version}`) });
    } catch (e) {
      dialog.showErrorBox(`${o.title} — 되돌리기 실패`,
        `이전 버전으로 되돌리지 못했습니다: ${(e && e.message) || e}\n이용 안내에 동의하지 않았으므로 이 버전은 켜지 않고 끝냅니다.`);
    }
    setTimeout(() => o.quit(), 300);
  }
  const hasPrevious = () => { try { return fs.existsSync(path.join(o.previousDir(), 'package.json')); } catch { return false; } };

  // ---------------------------------------------------------------- the ☰ line
  // One line (ctxmenu 'line'): 업데이트 · state · ↻ (check now) · 자동 switch. A newer version shows
  // its number with a dot and the line opens the update window; a declined notice shows a warning.
  function menuItems() {
    // a developer's copy: the line in its place, greyed, nothing to press (user 2026-11-29)
    if (dev) return [{ type: 'line', label: '업데이트', value: '개발 버전입니다', disabled: true, tip: '개발 사본 — 업데이트를 확인하지도 설치하지도 않습니다' }];
    const i = st.info;
    const c = cfg();
    const when = st.at ? `${Math.max(0, Math.round((Date.now() - st.at) / 60000))}분 전 확인` : '확인 전';
    const line = { type: 'line', label: '업데이트' };
    if (i && i.available) {
      const declined = i.notice && c.noticeDeclined === i.notice.version;
      Object.assign(line, {
        id: 'upd-show', value: `v${i.version}`, badge: declined ? 'warn' : 'dot',
        tip: declined ? '바뀐 이용 안내에 동의하지 않음 — 눌러서 다시 보기'
          : c.skipVersion === i.version ? '건너뛴 새 버전 — 눌러서 보기' : '새 버전 — 눌러서 업데이트',
      });
    } else if (st.error) {
      Object.assign(line, { value: '확인 실패', badge: 'warn', tip: `업데이트 확인 실패: ${st.error}` });
    } else {
      Object.assign(line, { value: i && i.none ? '릴리스 없음' : `v${o.version}${i ? ' 최신' : ''}`, tip: when });
    }
    line.actions = [{ id: 'upd-check', text: st.checking ? '…' : '↻', label: st.checking ? '확인 중...' : '업데이트 확인',
      tip: `지금 확인 · ${when}`, disabled: st.checking }];
    line.toggle = { id: 'upd-auto', label: '자동', long: '자동 업데이트 확인', on: c.autoCheck !== false, tip: '켤 때와 6시간마다 확인' };
    // 베타 받기 (user 2026-11-28): on only after its card (betaCard); off at once - nothing goes back
    line.toggles = [{ id: 'upd-beta', label: '베타', long: '베타 받기', on: c.beta === true,
      tip: c.beta === true ? '베타 받는 중 · 누르면 끔 — 끄면 정식 판이 지금 판을 넘을 때까지 이 판 그대로(되돌리지 않음)'
        : '정식 전 시험판도 받기 · 누르면 먼저 안내' }];
    return [line];
  }
  // -> keep the menu open?
  function menuAct(id) {
    if (dev) return false;
    if (id === 'upd-show') { show(); return false; }
    if (id === 'upd-check') { check({ manual: true }); return false; }
    if (id === 'upd-beta') {
      if (cfg().beta === true) {
        o.saveCfg({ beta: false });
        if (st.info && st.info.beta) st.info = null;   // a beta on offer is not one any more
        pageState();
        check();
        return true;
      }
      betaCard();                          // on: the card first (the tray's line too); the menu closes for it
      return false;
    }
    if (id === 'upd-auto') {
      const on = cfg().autoCheck === false;
      o.saveCfg({ autoCheck: on });
      if (on) start();
      return true;
    }
    return false;
  }

  // UPDATE_DEMO=<png prefix>: the window's steps on made-up data, one capture each (layout check)
  async function demo(prefix) {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    st.demo = true;                      // shown as an installed copy would see it
    st.info = {
      available: true, version: '9.9.0', needFull: false, full: { size: 145e6 }, notice: { version: 99 }, page: '',
      notes: '- **업데이트 창**: 다운로드 진행 막대 · 서명 확인 · 설치 후 다시 시작\n- 처음 실행 이용 안내\n- 내 직군 칩 메뉴',
    };
    const steps = [
      ['available', () => { st.phase = 'available'; }],
      ['preparing', () => { st.phase = 'preparing'; st.progress = null; }],
      ['downloading', () => { st.phase = 'downloading'; st.progress = { received: 37.4e6, total: 53.1e6, speed: 2.6e6, eta: 6 }; }],
      ['verifying', () => { st.phase = 'verifying'; }],
      ['installing', () => { st.phase = 'installing'; }],
      ['error-tampered', () => { st.phase = 'error'; st.error = '서명이 맞지 않음'; st.tampered = true; }],
      ['error-network', () => { st.phase = 'error'; st.error = 'fetch failed (ECONNRESET)'; st.tampered = false; }],
      ['kept', () => { st.phase = 'kept'; }],
    ];
    st.phase = 'available';
    openWindow();
    await wait(1200);
    for (const [name, set] of steps) {
      set();
      send();
      await wait(450);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(`${prefix}-${name}.png`, img.toPNG());
    }
  }

  // MOBINGI_UPDATE_SELFTEST=<dir with files/> (the developer's end-to-end test of a built copy):
  // install those files the way 업데이트 does - hand over, quit, swap, restart, healthy start. The
  // variable is dropped first, so the restarted version does not do it again. No download and no
  // signature check here: whoever can set this variable can run anything as the user already.
  async function selfTest(dir) {
    delete process.env.MOBINGI_UPDATE_SELFTEST;
    try {
      const files = path.join(dir, 'files');
      const pkg = JSON.parse(fs.readFileSync(path.join(files, 'package.json'), 'utf8'));
      await installStaged({ dir, files }, { version: pkg.version, notes: 'self-test' });
    } catch (e) {
      try { fs.appendFileSync(logFile, `${new Date().toISOString()} selftest failed: ${(e && e.message) || e}\n`); } catch { /* no log */ }
      o.quit();
    }
  }

  return { start, check, show, afterStart, rollback, hasPrevious, menuItems, menuAct, pageState, demo, selfTest, keepTop, state: () => st, betaWindow: () => betaWin, dev: () => dev };
}

module.exports = { create };
