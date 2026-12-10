'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const pageTest = process.env.RELENTLESS_PAGE_TEST;
if (pageTest) require('./shared/offscreen').install();
const { app, BrowserWindow, ipcMain, nativeImage, net, screen, Tray } = require('electron');
const cli = require('./shared/findcli');
const consent = require('./shared/consent');
const ctxmenu = require('./shared/ctxmenu');
const dockLib = require('./shared/dock');
const dragkeys = require('./shared/dragkeys');
const hitpoll = require('./shared/hitpoll');
const lockLib = require('./shared/lock');
const tipUi = require('./tip-ui');
const scenarioWindow = require('./scenario-window');
const scenarioSettings = require('./scenario-settings-ui');
const scenarioModel = require('./scenario-model');
const scenarioProcess = require('./scenario-process');
const webhook = require('./webhook');
const webhookUi = require('./webhook-ui');
const agentCommands = require('./agent-commands');
const alertsLib = require('./alerts');
const updater = require('./shared/updater');
const updateUi = require('./shared/update-ui');
const toastUi = require('./shared/toast-ui');
const trayState = require('./shared/tray-state');
const applog = require('./shared/applog');
const applogUi = require('./shared/applog-ui');
const autostartLib = require('./shared/autostart');
const nogameLib = require('./shared/nogame');
const { bounds, horizontalDock } = require('./placement');

const ID = 'relentless-automation';
const NAME = '극악무도한 자동화';
const ASSETS = path.join(__dirname, '..', 'assets');
const ICON = path.join(ASSETS, 'icon.png');
const DEV = !app.isPackaged || fs.existsSync(path.join(__dirname, '..', '.git'));
const DEV_PREVIEW = DEV && process.argv.includes('--dev-preview', 2);
const SIZE = 48;
const SCALE = { min: 70, max: 150, step: 10 };const scaleStep = (value, fallback = 100) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= SCALE.min && n <= SCALE.max && n % SCALE.step === 0 ? n : fallback;
};

app.setName(DEV ? `${ID}-dev` : ID);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
if (pageTest) {
  app.setPath('appData', pageTest);
  app.setPath('userData', pageTest);
}

let cfg = {};
let game = {};
let active = false;
let blocked = false;
let needsResume = false;
let retrying = null;              // { next, tries }: a refusal the runner tries again at next (epoch ms)
let pauseNote = '';               // the pause's own text for the tooltip: a heavy bag, an in-game popup / 부활
let workNote = '';                // the runner's note while running ("가방 무게 91% · 채집 쉼")
let stopping = null;
let stopWarning = '';
let cliMissing = false;          // the last run ended on MabinogiMobile_CLI.exe not found: ☰'s first line says so
let quitting = false;
let scenarios = scenarioModel.defaults();
let hidden = false;
let interactive = false;
let testCursor;
let workPath = [];
let hooks = { hooks: [] };
let runInfo = null;               // the run going on: { scenario, budget, by, startBalance, attempts, billable, percent, startedAt }
let channel = null;               // the AI agent channel (shared/agent.js)
let lastPause = null;             // the pause going on, for the channel's status: { kind, text, quiet, next, tries }
let win, scenario, editor, webhooks, alerts, menu, tray, trayUi, tracker, dock, hit, lock, lockTip, updates, autostart, log, logUi, toast;
let noGame = null;               // no game window -> hidden (shared/nogame.js, 'hide' fixed - user 12-03)
const runner = scenarioProcess.create(onScenarioStatus, pageTest ? require('../test/smoke').spawnWorker : undefined);
const file = (name) => path.join(app.getPath('userData'), name);
const cursor = () => testCursor ?? screen.getCursorScreenPoint();
const scale = () => (cfg.scale ?? 100) / 100;
const overlayZoom = () => win?.webContents.getZoomFactor() ?? scale();
const send = (data) => { if (win && !win.isDestroyed()) win.webContents.send('widget-state', data); };
const webPreferences = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false };

function saveCfg(patch) {
  const next = { ...cfg };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(file('overlay.tmp'), JSON.stringify(next, null, 2));
  fs.renameSync(file('overlay.tmp'), file('overlay.json'));
  cfg = next;
}

function gameRect() {
  if (!game.found || game.minimized || !game.rect) return null;
  const [x, y, width, height] = game.rect;
  return screen.screenToDipRect(null, { x, y, width, height });
}

function placeScenario() {
  scenario?.place(horizontalDock(cfg) === 'left' ? 'right' : 'left', overlayZoom());
}

function place() {
  if (!win || win.isDestroyed() || dock?.active()) return;
  const g = gameRect();
  const area = g ? screen.getDisplayMatching(g).workArea : cfg.appPos
    ? screen.getDisplayNearestPoint(cfg.appPos).workArea : screen.getPrimaryDisplay().workArea;
  const zoom = Math.min(scale(), area.width / SIZE, area.height / SIZE);
  const zoomChanged = Math.abs(overlayZoom() - zoom) > .001;
  if (zoomChanged) win.webContents.setZoomFactor(zoom);
  const size = Math.round(SIZE * zoom);
  const target = bounds({ area, game: g, position: cfg, size });
  const old = win.getBounds();
  // Windows may keep extra transparent height below its native minimum size.
  if (zoomChanged || old.x !== target.x || old.y !== target.y || old.width !== size) {
    win.setBounds(target);
    lockTip?.place();
    toast?.place();
  }
  placeScenario();
}

function setActive(on) {
  if (on === active) return;
  active = on;
  blocked = false;
  retrying = null;
  pauseNote = '';
  workNote = '';
  needsResume = false;
  stopping = null;
  stopWarning = '';
  if (active) {
    lock.unlock();
    setShown(true);
  } else if (tray) tray.setToolTip(`${NAME}\n클릭: 숨기기`);
  if (!on) {
    workPath = [];
    lockTip?.show(null);
  }
  lock.sample(cursor());
  publishActivity();
  if (!on) scenario?.publish({ type: 'scenario-progress', percent: null });
  log?.log('info', NAME, on ? '활성화했습니다.' : '비활성화했습니다.');
}

function publishActivity() {
  const message = { type: 'active', on: active, blocked, stopping };
  send(message);
  scenario?.publish(message);
}

const selectedScenario = () => scenarios.entries.find((entry) => entry.id === scenarios.selected);
const scenarioName = () => selectedScenario()?.name ?? '';

function requestStop() {
  if (stopping === 'force') return;
  stopping = stopping === 'finish' ? 'force' : 'finish';
  const force = stopping === 'force';
  needsResume = false;
  runner.stop(force);
  log?.log('info', NAME, force ? '현재 작업 강제 중단 요청' : '현재 작업이 끝나면 시나리오를 중지합니다.');
  publishActivity();
}

function toggleActivity() {
  if (active) {
    if (runner.busy()) requestStop();
    else setActive(false);
    return;
  }
  if (runner.busy()) return;
  idleQuiet = true;
  // nothing to run: the settings window itself (user 12-10, was a toast "시나리오 설정에서 … 선택해 주세요")
  if (!scenarioModel.activeGoals(selectedScenario()).length) { showTip(null); editor.open(); }
  else if (pageTest) startPreview();
  else editor.openRun(selectedScenario());
}

function startPreview() {
  setActive(true);
  scenario?.publish({ type: 'scenario-progress', percent: 64 });
}

function onScenarioStatus(info) {
  alerts?.status(info);
  if (info.state === 'progress') {
    if (runInfo) runInfo.percent = info.percent;
    if (active) scenario?.publish({ type: 'scenario-progress', percent: info.percent });
    return;
  }
  // the paid attempts so far (runner.js spend) - for the agent channel's wings, not logged
  if (info.state === 'spend') {
    if (runInfo) Object.assign(runInfo, { attempts: info.attempts, billable: info.billable });
    return;
  }
  if (Array.isArray(info.path)) {
    workPath = info.path;
    sampleWorkTip(cursor());
  }
  if (info.state === 'work') return;
  if (info.state === 'count') { keepCounts(info.counts); return; }
  // the tooltip's extra line ("가방 무게 91% · 채집 쉼") - not logged
  if (info.state === 'note') { workNote = typeof info.text === 'string' ? info.text : ''; return; }
  // a retry that clears by itself (info.quiet, runner.js SELF_CLEARING) is the app's own decision: info, no toast (user 12-02)
  const severity = ['blocked', 'manual', 'stop-warning'].includes(info.state) && !info.quiet ? 'warn' : 'info';
  const spent = Number.isInteger(info.spent) ? ` · 정령의 날개 ${info.spent}개 사용` : '';
  // detail: the game's own words (English) - the app log's detail only, never a toast (runner/words.js)
  const entry = log?.log(severity, NAME, `${info.text}${spent}`, ...(typeof info.detail === 'string' ? [info.detail] : []));
  if (info.state === 'stop-warning') {
    stopWarning = info.text;
    notify({ text: info.text, level: 'action', log: entry?.id });
    return;
  }
  if (info.state === 'manual') {
    notify({ text: info.text, level: 'action', log: entry?.id });
    return;
  }
  if (info.state === 'ended') {
    cliMissing = info.noexe === true;
    runInfo = null;
    setActive(false);
    if (quitting) app.quit();
    else notify({ text: `${info.text}${spent}`, level: 'info', log: entry?.id });
    return;
  }
  blocked = info.state === 'blocked';
  needsResume = !stopping && blocked && info.manual;
  // a refusal the runner tries again (runner.js retry): the tooltip counts down to the next try; a toast on the first only
  retrying = blocked && info.kind === 'retry' && Number.isFinite(info.next) ? { next: info.next, tries: info.retry } : null;
  // a heavy bag's pause (runner.js weightPause): its text in the tooltip, kept up to date without a new toast (again)
  pauseNote = blocked && (info.kind === 'weight' || (info.kind === 'retry' && info.manual)) ? info.text : '';     // + a popup's kind (user 12-02)
  lastPause = blocked ? { kind: info.kind === 'retry' && info.manual ? 'popup' : info.kind ?? null, text: info.text, quiet: !!info.quiet,
    next: Number.isFinite(info.next) ? info.next : null, tries: info.retry ?? null } : null;
  publishActivity();
  if (blocked && !info.quiet && !(info.kind === 'retry' && info.retry > 1) && !info.again) notify({ text: info.text, level: 'action', log: entry?.id });
}

// 횟수 수행 (user 12-07): what the run has done so far, kept in the running scenario's count goals - a stopped run goes
// on from there; the goal applied anew from the goal window starts from 0 (it has no done)
function keepCounts(counts) {
  const id = runInfo?.scenario.id;
  if (!id || !Array.isArray(counts)) return;
  let changed = false;
  const entries = scenarios.entries.map((entry) => (entry.id !== id ? entry : { ...entry, goals: entry.goals.map((goal) => {
    // 아이템 양산 (user 12-10) counts the same way, said with mass: true
    const mass = goal.type === scenarioModel.MASS;
    const said = (mass || goal.type === scenarioModel.COUNT) && goal.enabled !== false &&
      counts.find((c) => c.item === goal.item && c.method === goal.method && !!c.mass === mass);
    if (!said || !Number.isSafeInteger(said.done)) return goal;
    const done = mass ? Math.max(0, said.done) : Math.min(goal.quantity, Math.max(0, said.done));
    if ((goal.done ?? 0) === done) return goal;
    changed = true;
    const { done: _, ...rest } = goal;
    return done ? { ...rest, done } : rest;
  }) }));
  if (changed) { scenarios = { ...scenarios, entries }; saveCfg({ scenarios: scenarioModel.stored(scenarios) }); }      // not saveScenarios: the run goes on
}

// a run from the 실행 확인 dialog (by null) or the agent channel (by = the agent's name): the same start, and an agent's
// start says so in a toast and the app log (design §3.4)
function startRun(entry, goals, budget, by, balance = null) {
  if (active || runner.busy() || !entry) return false;
  if (!runner.start(goals, budget)) return false;
  runInfo = { scenario: { id: entry.id, name: entry.name }, budget, by, startBalance: balance, attempts: 0, billable: 0,
    percent: null, startedAt: new Date().toISOString() };
  alerts.start(entry.name);
  setActive(true);
  if (by) {
    const text = `에이전트가 시작: ${entry.name} · 날개 최대 ${budget.toLocaleString('ko-KR')}개 · ${by}`;
    notify({ text, level: 'info', log: log?.log('info', NAME, text)?.id });
  }
  return true;
}

// the AI agent channel (user 12-02, docs/agent-channel-design.md): always on - 127.0.0.1 standalone, or registered in the
// mobingi-addon host (shared/agent.js decides). This app's commands: agent-commands.js.
function startAgent() {
  const agentLib = require('./shared/agent');
  const stop = (force) => {
    if (!runner.busy()) return;
    if (!stopping) requestStop();                  // finish the current work
    if (force && stopping !== 'force') requestStop();
  };
  channel = agentLib.create({ app: ID, name: NAME, version: app.getVersion(), dev: DEV, dir: path.join(app.getPath('appData'), 'mobingi-agent'),
    log: (level, src, msg, detail) => log?.log(level, src, msg, ...(typeof detail === 'string' ? [detail] : [])),
    applog: log, consent: () => (cfg.notice ?? 0) >= consent.noticeVersion(__dirname),
    show: () => setShown(true), hide: () => setShown(false), updates, wings: wingBalance,
    commands: agentCommands.create({ fail: agentLib.fail,
      state: () => ({ active, busy: runner.busy(), blocked, stopping, needsResume, pause: lastPause, note: workNote,
        workPath, percent: runInfo?.percent ?? null, scenario: runInfo?.scenario ?? null, startedAt: runInfo?.startedAt ?? null,
        run: runInfo }),
      scenarios: () => scenarios, saveScenarios,
      start: (entry, budget, by, balance) => {
        if (scenarios.selected !== entry.id) saveScenarios({ ...scenarios, selected: entry.id });
        return startRun(entry, scenarioModel.activeGoals(entry), budget, by, balance);
      },
      stop, resume: () => runner.resume(),
      hooks: () => hooks,
      saveHooks: (next, note) => {
        webhook.save(file('webhooks.json'), next);
        hooks = next;
        log?.log('info', NAME, `${note} · 에이전트`);
      },
      testHook: async (hook) => {
        const result = await webhook.post(hook, webhook.message({ kind: 'test' }, NAME), (...args) => net.fetch(...args));
        return result.ok ? { ok: true, text: SENT } : { ok: false, text: `보내지 못했습니다(${result.reason}).` };
      },
      balance: wingBalance }) });
  channel.start();
}

// the wings held now (free get_currencies) - the agent start's 20 % rule
async function wingBalance() {
  if (pageTest) return 73000;
  const api = require('./runner/connector').create();
  const rows = api.payloadList(await api.call('get_currencies', null, { fresh: true }));
  const row = (rows ?? []).find((r) => r.DisplayName === api.WING);
  if (!Number.isSafeInteger(row?.Amount)) throw new Error('정령의 날개 잔액을 읽지 못했습니다');
  return row.Amount;
}

// a 아이템 양산 goal's 예상 줄 (user 12-10): free reads only (the stock, the works, the craft recipes); the page test a
// fixed answer. A refusal / no game -> the Korean words (runner/words.js)
async function massEstimate(goal, before) {
  if (pageTest) return { count: 12, short: '철괴', wings: 25, hours: 6, before: before.length > 0 };
  const { estimateMass, End } = require('./runner/runner');
  try {
    return await estimateMass(require('./runner/connector').create(), require('./runner/recipes.json'), goal, before);
  } catch (error) {
    if (error instanceof End) throw error;
    throw new Error(require('./runner/words').failure(error).text);
  }
}

function saveScenarios(next) {
  saveCfg({ scenarios: scenarioModel.stored(next) });      // 양산 goals in the form an older version reads (scenario-model.js)
  scenarios = next;
  setActive(false);
  scenario.publish({ type: 'scenario-name', name: scenarioName() });
}

// no game window -> the widget hides by itself (user 12-03: no setting, shared/nogame.js with 'hide' fixed). Its own
// state, apart from the user's 위젯 숨기기 (hidden): it hides even while a run goes on (the run, webhooks and the agent
// channel keep going), and comes back with the game. The tray icon (click: show) is the way to it meanwhile.
const autoHidden = () => !!noGame?.hidden();
function applyAutoHide() {
  if (!win || win.isDestroyed()) return;
  if (autoHidden()) {
    dock?.cancel();
    lockTip?.show(null);
    win.hide();
  } else if (!hidden) {
    place();
    win.showInactive();
    keepDialogsOnTop();
  }
  hit?.tick();
  trayUi?.update({ hidden: hidden || autoHidden() });
}

function setShown(show) {
  if (!win || win.isDestroyed() || (!show && active)) return;
  if (show && autoHidden()) noGame.reveal();      // asked for by hand: shown until the game next comes or goes
  hidden = !show;
  if (show) {
    place();
    win.showInactive();
    keepDialogsOnTop();
  } else {
    dock?.cancel();
    lockTip?.show(null);
    win.hide();
  }
  hit.tick();
  trayUi?.update({ hidden: hidden || autoHidden() });
  if (active) tray?.setToolTip(`${NAME} · 활성\n우클릭: 중지`);
}

function resetPosition() {
  dock?.cancel();
  saveCfg({ appPos: undefined, dock: undefined, m: undefined, cx: undefined, align: undefined,
    dx: undefined, fy: undefined, fyb: undefined, valign: undefined, scenarioDockSide: undefined });
  place();
}

// 웹훅 알림 (user 2026-12-01): webhooks.json beside overlay.json; alerts.js decides when, webhook.js what and where.
// No address in the app log: a failure names the hook and the HTTP status.
const SENT = '보냈습니다. 디스코드 채널을 확인해 주세요.';
const postAlert = (event) => pageTest ? Promise.resolve(null) : webhook.sendAll(hooks.hooks, event, { app: NAME,
  fetch: (...args) => net.fetch(...args), fail: (name, reason) => log?.log('warn', NAME, `웹훅 「${name}」 보내기 실패 (${reason})`) });

function startWebhooks() {
  hooks = webhook.load(file('webhooks.json'));
  alerts = alertsLib.create({ deliver: postAlert });
  setInterval(() => alerts.tick(), 15000).unref();
  webhooks = webhookUi.create({ gameRect, webPreferences, scale, read: () => hooks,
    save: (next) => {
      webhook.save(file('webhooks.json'), next);
      hooks = next;
      log?.log('info', NAME, `웹훅 ${next.hooks.length}개 저장 (사용 ${next.hooks.filter((hook) => hook.on).length}개)`);
    },
    test: async (hook) => {
      if (pageTest) return { ok: true, text: SENT };
      const result = await webhook.post(hook, webhook.message({ kind: 'test' }, NAME), (...args) => net.fetch(...args));
      return result.ok ? { ok: true, text: SENT } : { ok: false, text: `보내지 못했습니다(${result.reason}). 주소를 확인해 주세요.` };
    } });
}

const markHealthy =() => { if (!DEV) updater.markHealthy(file('update-ok.json'), app.getVersion()); };
const askNotice = (mode) => consent.ask({ dir: __dirname, iconDir: ASSETS, title: `${NAME} — 이용 안내`,
  mode, seen: cfg.notice || 0, near: gameRect, zoom: scale(), onShown: markHealthy });

function keepDialogsOnTop() {
  updates.keepTop();
  consent.keepTop();
  logUi?.keepTop();
  editor?.keepTop();
  webhooks?.keepTop();
  cliCard?.keepTop();
}

function keepToastsAndDialogsOnTop() {
  const toastWin = toast?.window();
  if (toastWin?.isVisible()) toastWin.moveTop();
  keepDialogsOnTop();
}

function showTip(text) {
  if (!text) {
    lockTip?.show(null);
    return;
  }
  lockTip ??= tipUi.create({ overlay: win, title: `${NAME} — 툴팁`, zoom: overlayZoom, webPreferences, under: keepToastsAndDialogsOnTop });
  lockTip.show(text);
}

function showLockTip(text) {
  if (active) return;
  showTip(typeof text === 'string' && !hidden && !menu?.isOpen() && lock.state().hint === 'big' ? text : null);
}

// "다음 시도 3분 뒤 · 4회째" (rounded up; under a minute in seconds)
// every toast of this app goes away by itself after TOAST_SEC, any level (user 12-02: they piled up; the widget's red
// shows a pause and the app log keeps the rest). shared/toast.js arm() times an 'action' one out when sec is given.
// TODO (user 12-02, next version with 개발담당 1): the "알림 n건 — 마지막: …" summary of toasts kept while the game was
// hidden is made inside shared/toast-ui.js without sec, so it still stays until clicked - give toast-ui a per-app time.
const TOAST_SEC = 10;
function notify(m) { return toast?.notify({ ...m, sec: TOAST_SEC }); }

// ☰ → 커넥터 위치 지정… (user 12-06): where MabinogiMobile_CLI.exe is - the 커넥터 위치 card (shared/clicard.js, user
// 12-07: state line · path box · 🔍 찾기 · 자동 감지); a pick is kept in the settings (cfg.cliPath) and tried right after
// MOBINGI_CLI (shared/findcli.js); 자동 감지 that finds it drops the pick (null). Inside mobingi-addon the host's card.
let cliCard = null;
const connectorCard = () => (cliCard ??= require('./shared/clicard').create({ get: () => cfg.cliPath || null,
  set: (file) => { saveCfg({ cliPath: file || null }); cli.setChosen(() => cfg.cliPath || null); },
  near: gameRect, zoom: scale, title: NAME, log: (level, text) => log?.log(level, NAME, '커넥터 위치', text) }));
let picking = false;
async function pickCli() {
  if (picking) return;
  picking = true;
  try {
    lockTip?.show(null);
    // inside mobingi-addon the host's one path and its card; the app's own cliPath unused
    const host = cli.hostCli();
    const r = host ? await host.pick() : await connectorCard().open();
    if (!r || r.picked === false || r.changed === false) return;
    cliMissing = false;
    log?.log('info', NAME, '커넥터 위치 지정', r.path || '자동 감지');
  } catch (error) {
    log?.log('warn', NAME, '커넥터 위치 지정 실패', String(error?.message || error));
  } finally {
    picking = false;
  }
}

function retryTip(now = Date.now()) {
  if (!retrying) return '';
  const left = Math.max(0, retrying.next - now);
  const when = left < 60000 ? `${Math.ceil(left / 1000)}초` : `${Math.ceil(left / 60000)}분`;
  return `다음 시도 ${when} 뒤 · ${retrying.tries}회째`;
}

// idle: what a click does, right away (user 12-10 - newcomers did not find the right click)
let idleShown = false;
let idleQuiet = false;            // a click on the widget: no idle tooltip until the cursor leaves it
const idleTip = () => (scenarioModel.activeGoals(selectedScenario()).length ? '클릭 실행 · 우클릭 메뉴' : '클릭 시나리오 설정 · 우클릭 메뉴');
function sampleWorkTip(point) {
  const { x, y, width, height } = win.getBounds();
  const overWidget = !!point && point.x >= x && point.x < x + width && point.y >= y && point.y < y + Math.min(width, height);
  const canShow = overWidget && win.isVisible() && !dock?.active() && !menu?.isOpen() && !editor?.isOpen() && !webhooks?.isOpen() &&
    !logUi?.window()?.isVisible();
  if (!overWidget) idleQuiet = false;
  if (!active) {
    // locked: the lock's own hint has the tooltip (showLockTip)
    if (lock.locked() || !canShow || idleQuiet || hidden || runner.busy()) { if (idleShown) showTip(null); idleShown = false; return; }
    idleShown = true;
    showTip(idleTip());
    return;
  }
  const status = stopping === 'finish' ? '종료 예정 · 한 번 더 누르면 강제 중단' : stopping === 'force'
    ? stopWarning || '현재 작업 중단 요청 중' : blocked ? ['작업 일시 중지', pauseNote, retryTip()].filter(Boolean).join(' · ')
      : workNote;
  const path = [workPath.join('\n> '), status].filter(Boolean).join('\n');
  showTip(canShow ? path : null);
}

function menuItems() {
  return [
    ...(cliMissing ? [{ id: 'cli-pick', type: 'item', label: '⚠ AI 커넥터를 찾지 못했습니다', tip: '눌러서 커넥터 위치 지정', warn: true }] : []),
    ...(lock?.topItems() ?? []),
    { type: 'title', label: NAME },
    { id: 'activate', type: 'item', label: stopping === 'force' ? '중단 요청 중' : stopping === 'finish' ? '강제 중단'
      : active && runner.busy() ? '현재 작업 후 중지' : active ? '중지' : '활성화', disabled: stopping === 'force' },
    { id: 'scenario-select', type: 'item', label: '시나리오 선택', disabled: runner.busy() },
    { id: 'webhook', type: 'item', label: '웹훅 등록' },
    { id: 'cli-pick', type: 'item', label: '커넥터 위치 지정…', tip: cli.shownPath(cfg.cliPath) ? `지정: ${cli.shownPath(cfg.cliPath)}` : '' },
    ...(needsResume ? [{ id: 'resume', type: 'item', label: '인게임 팝업 닫고 재개' }] : []),
    ...(DEV_PREVIEW && !active && !runner.busy() ? [{ id: 'preview', type: 'item', label: '시나리오 미리보기' }] : []),
    ...(DEV_PREVIEW && active && !runner.busy()
      ? [{ id: 'preview-blocked', type: 'toggle', label: '인게임 팝업 차단 미리보기', on: blocked }] : []),
    { type: 'sep' },
    { id: 'visibility', type: 'item', label: hidden || autoHidden() ? '위젯 보이기' : '위젯 숨기기', disabled: active && !autoHidden(),
      tip: active ? '활성 중에는 위젯을 표시합니다.' : undefined },
    { id: 'scale', type: 'stepper', label: '배율', value: cfg.scale, unit: '%', ...SCALE, tip: '위젯·메뉴·설정 창 전체 크기' },
    { id: 'lock-auto', type: 'toggle', label: '자동 잠금', on: cfg.lock === true,
      tip: '비활성 상태에서 위젯 밖으로 나가고 3초 뒤 잠깁니다. 위젯 위에서 마우스를 흔들면 풀립니다.' },
    ...toast.menuItems(),
    { type: 'sep' },
    ...updates.menuItems(),
    { type: 'sep' },
    { type: 'bar', buttons: [{ id: 'notice', icon: 'info', label: '이용 안내 보기' },
      { id: 'reset-pos', icon: 'locate', label: '위치 초기화' }, autostart.button(),
      { id: 'applog', icon: 'log', label: '앱 로그 보기' }, ...toast.barButtons()],
      end: { id: 'quit', icon: 'power', text: '종료', label: '종료' } },
  ];
}

function menuAct(id, option) {
  if (id === 'scale') {
    const next = scaleStep(option, cfg.scale);
    if (next !== cfg.scale) { saveCfg({ scale: next }); place(); editor?.place(); webhooks?.place(); }
    return true;
  }
  if (id.startsWith('upd-')) return updates.menuAct(id);
  if (id.startsWith('toast-')) return toast.menuAct(id, option);
  if (id === 'autostart') return !DEV && (option === 'on' || option === 'off') && autostart.set(option === 'on');
  if (id === 'activate') setImmediate(toggleActivity);
  if (id === 'scenario-select' && !runner.busy()) setImmediate(() => { lockTip?.show(null); editor.open(); });
  if (id === 'webhook') setImmediate(() => { lockTip?.show(null); webhooks.open(); });
  if (id === 'resume' && needsResume) runner.resume();
  if (id === 'preview' && DEV_PREVIEW && !active && !runner.busy()) startPreview();
  if (id === 'preview-blocked' && DEV_PREVIEW && active && !runner.busy()) { blocked = !blocked; publishActivity(); return true; }
  if (id === 'visibility') setShown(hidden || autoHidden());
  if (id === 'reset-pos') resetPosition();
  if (id === 'lock-release') return lock.menuAct(id);
  if (id === 'lock-auto') { lock.toggle(); return true; }
  if (id === 'notice') setImmediate(() => askNotice('view'));
  if (id === 'applog') setImmediate(() => logUi.open());
  if (id === 'cli-pick') setImmediate(() => void pickCli());
  if (id === 'quit') app.quit();
  return false;
}

function createTray(TrayType = Tray) {
  tray = new TrayType(nativeImage.createFromPath(path.join(ASSETS, 'tray.png')));
  trayUi = trayState.create({ tray, dir: ASSETS, name: NAME });
  trayUi.update({ hidden: hidden || autoHidden() });
  tray.on('click', () => setShown(hidden || autoHidden()));
  tray.on('right-click', () => {
    lockTip?.show(null);
    menu?.close();
    tray.popUpContextMenu(ctxmenu.toNative(menuItems(), menuAct));
  });
  return tray;
}

function openMenu() {
  alerts?.confirm();      // the user is here: an ended run's 중단 alert stops repeating (a pause goes on until it clears)
  lockTip?.show(null);
  const { x, y } = cursor();
  menu ??= ctxmenu.create();
  menu.open({ build: menuItems, act: menuAct, zoom: scale(), anchor: { x, y, right: true, beside: win.getBounds() },
    onClose: keepDialogsOnTop });
}

function createWindow(keys, refocus) {
  win = new BrowserWindow({ width: SIZE, height: SIZE, minWidth: 1, minHeight: 1, show: false, frame: false, transparent: true, hasShadow: false,
    resizable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, title: NAME, icon: ICON,
    webPreferences });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  win.on('move', placeScenario);
  win.on('show', placeScenario);
  win.on('hide', placeScenario);
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  lock = lockLib.create({ win, zoom: overlayZoom, enabled: () => cfg.lock === true, save: (on) => saveCfg({ lock: on }),
    appMode: () => hidden, blocked: () => active || dock?.active() || menu?.isOpen() || logUi?.window()?.isVisible() || editor?.isOpen() ||
      webhooks?.isOpen(),
    opacity: () => 1, side: () => cfg.dock === 'left' ? 'left' : 'right',
    toPage: (data) => { send(data); scenario?.setDim(data.dim); } });
  hit = hitpoll.create({ win, zoom: overlayZoom, cursor, hold: () => dock?.active(),
    sample: (point) => { lock.sample(point); sampleWorkTip(point); }, locked: () => lock.locked(), get: () => interactive,
    set: (on) => { interactive = on; win.setIgnoreMouseEvents(!on); } });
  dock = dockLib.create({ win, name: app.getName(), title: NAME, gameRect, cursor, keys, refocus,
    appMode: () => !gameRect(), dock: () => cfg.dock, valign: () => cfg.valign,
    onState: ({ on }) => { if (on) interactive = true; else hit.tick(); },
    onDrop: ({ dropped, ...position }) => {
      saveCfg({ ...position, scenarioDockSide: horizontalDock({ dock: position.dock, scenarioDockSide: horizontalDock(cfg) }) });
      place();
      keepDialogsOnTop();
    },
    onCancel: () => { place(); keepDialogsOnTop(); } });
  ipcMain.on('ui', (event, action, value) => {
    if (action === 'tip-size') { lockTip?.measure(event.sender, value); return; }
    if (event.sender !== win.webContents) return;
    if (action === 'hits') hit.setRects(value);
    if (action === 'lock-bound') lock.setBound(value?.rects, value?.fresh);
    if (action === 'lock-tip') showLockTip(value);
    if (action === 'drop') dock.end();
    if (lock.locked() || dock.active()) return;
    if (action === 'drag') dock.start();
    if (action === 'activate') toggleActivity();
    if (action === 'menu') openMenu();
  });
  return win.loadFile(path.join(__dirname, 'index.html'));
}

function trackerSend(text) {
  if (!tracker?.stdin.writable) return false;
  tracker.stdin.write(`${text}\n`);
  return true;
}

function startTracker(keys, refocus) {
  tracker = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(__dirname, 'gamewin.ps1'), '-Owner', String(process.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  tracker.stdin.on('error', () => {});
  tracker.on('error', (error) => log.log('warn', NAME, '게임 창을 찾는 도구를 실행하지 못했습니다.', error.message));
  createInterface({ input: tracker.stdout }).on('line', (line) => {
    let next;
    try { next = JSON.parse(line); } catch { return; }
    if (next.type === 'keys') { keys.feed(next); return; }
    if (next.type === 'front') { refocus.done(); return; }
    if (next.found && !game.found) cli.forget();      // the game just came: a 'not found' is looked at again now
    game = next;
    place();
    noGame?.tick(!!game.found);
  });
  tracker.on('exit', () => { game = {}; place(); noGame?.tick(false); });
}

async function start() {
  try { cfg = JSON.parse(fs.readFileSync(file('overlay.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  cfg.scale = scaleStep(cfg.scale);
  cfg.cliPath = typeof cfg.cliPath === 'string' && cfg.cliPath ? cfg.cliPath : null;
  cli.setChosen(() => cfg.cliPath || null);
  if (cfg.scenarios) {
    try { scenarios = scenarioModel.validate(cfg.scenarios); }
    catch (error) { console.error(`시나리오 설정: ${error.message}`); }
  } else if (cfg.notice) scenarios = scenarioModel.legacyDefaults();   // used before 1.11.0 and never saved: what it had
  updates = updateUi.create({ dir: ASSETS, repo: ID, app: ID, title: NAME, version: app.getVersion(),
    userData: app.getPath('userData'), dev: () => DEV, canInstall: () => app.isPackaged && !DEV, cfg: () => cfg, saveCfg, zoom: scale,
    stageRoot: () => path.join(process.resourcesPath, '.update'), previousDir: () => path.join(process.resourcesPath, '.update', 'previous'),
    installOpts: () => ({ appDir: path.join(process.resourcesPath, 'app'), keep: [], launch: process.execPath,
      launchCwd: path.dirname(process.execPath) }), near: gameRect, quit: () => app.quit(),
    page: (data) => { if (data.type === 'update-toast') notify({ text: data.text, level: data.level }); } });

  const version = consent.noticeVersion(__dirname);
  if ((cfg.notice ?? 0) < version) {
    const answer = await askNotice(!DEV && updates.hasPrevious() ? 'guard' : 'ask');
    if (answer === 'rollback') { updates.rollback(); return; }
    if (answer !== true) { app.quit(); return; }
    saveCfg({ notice: version, noticeAt: new Date().toISOString() });
  }
  log = applog.create({ dir: file('logs'), app: ID, version: app.getVersion(), dev: DEV });
  log.log('info', NAME, `시작 · ${app.getVersion()}`);
  logUi = applogUi.create({ log, title: NAME, zoom: scale, near: gameRect });
  autostart = autostartLib.create({ name: `mobingi-${ID}`, installed: () => !DEV, exe: () => process.execPath,
    want: () => cfg.autostart === true, save: (on) => saveCfg({ autostart: on }),
    onFail: (_kind, text) => notify({ text, level: 'warn' }),
    login: { get: (options) => DEV ? {} : app.getLoginItemSettings(options),
      set: (options) => { if (!DEV) app.setLoginItemSettings(options); } } });
  const keys = dragkeys.create({ send: (on) => trackerSend(on ? 'keys on' : 'keys off') });
  const refocus = dragkeys.refocus({ front: () => game.front === 'game', ask: () => trackerSend('front') });
  await createWindow(keys, refocus);
  scenario = await scenarioWindow.create({ overlay: win, name: scenarioName(), title: `${NAME} — 시나리오`,
    webPreferences, under: keepToastsAndDialogsOnTop });
  editor = scenarioSettings.create({ overlay: win, gameRect, webPreferences, scale, read: () => scenarios, save: saveScenarios, estimate: massEstimate,
    start: (goals, budget) => { startRun(selectedScenario(), goals, budget, null); } });
  startWebhooks();
  toast = toastUi.create({ title: NAME, source: NAME, gameRect, gameVisible: () => !!gameRect(), zoom: scale,
    always: true, under: keepDialogsOnTop, onLog: (id) => logUi.open(id), settings: () => cfg.toast,
    save: (patch) => saveCfg({ toast: { ...cfg.toast, ...patch } }) });
  place();
  win.showInactive();
  markHealthy();

  if (pageTest) {
    await require('../test/smoke').run({ win, lock, dock, cfg: () => cfg, cursor: (point) => { testCursor = point; },
      setGame: (rect) => { game = { found: true, rect }; place(); }, menu: () => menu?.window(), toast: toast.window,
      lockTip: () => lockTip?.window(), scenario: scenario.window(), editor, webhooks, createTray,
      scenarioStatus: onScenarioStatus, logEntries: () => log.recent(),
      setCliMissing: (missing, picked) => { cliMissing = missing; cfg.cliPath = picked; },
      saveScenarios, legacyScenarios: scenarioModel.legacyDefaults });
    return;
  }
  noGame = nogameLib.create({ setting: () => 'hide', quiet: autostartLib.quiet(process.argv), setMode: () => {},
    onHide: applyAutoHide, onShow: applyAutoHide });
  if (noGame.hidden()) applyAutoHide();          // a quiet start (login · after an update): hidden before the game is even looked for
  setInterval(() => noGame.tick(!!game.found), 1000).unref();
  createTray();
  startTracker(keys, refocus);
  startAgent();
  updates.start();
  if (!DEV) {
    autostart.sync();
    setTimeout(() => updates.afterStart(), 4000);
    setTimeout(() => updater.cleanup(path.join(process.resourcesPath, '.update'), app.getVersion()), 90000);
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv) => { if (!autostartLib.quiet(argv)) setShown(true); });
  app.on('window-all-closed', () => {});
  app.whenReady().then(start).catch((error) => { console.error(error.stack); app.exit(1); });
}
app.on('before-quit', (event) => {
  if (runner.busy()) { event.preventDefault(); quitting = true; requestStop(); return; }
  channel?.stop(); dock?.cancel(); hit?.stop(); tracker?.kill(); tray?.destroy(); log?.close();
});
