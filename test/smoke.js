'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createInterface } = require('node:readline');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow, screen } = require('electron');
const { toCard } = require('../src/shared/cardwin');
const { ITEMS } = require('../src/scenario-model');
let worker;

function spawnWorker() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const messages = [];
  createInterface({ input: child.stdin }).on('line', (line) => messages.push(line));
  worker = { messages, finish() {
    child.stdin.end();
    child.stdout.end(`${JSON.stringify({ state: 'ended', text: '시나리오를 중지했습니다.' })}\n`);
    setImmediate(() => child.emit('close'));
  } };
  return child;
}

async function until(check, name) {
  for (let i = 0; i < 140; i += 1) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`Timed out: ${name}`);
}

async function capture(window, name) {
  const image = await until(async () => {
    await window.webContents.executeJavaScript('Promise.race([new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))), new Promise(resolve => setTimeout(resolve, 150))])');
    try {
      const frame = await window.webContents.capturePage();
      return !frame.isEmpty() && frame;
    } catch (error) {
      if (error.message !== 'UnknownVizError') throw error;
      return false;
    }
  }, `capture ${name}`);
  fs.writeFileSync(path.join(process.env.RELENTLESS_CAPTURE, `${name}.png`), image.toPNG());
}

async function run({ win, lock, dock, cfg, cursor, setGame, menu, toast, lockTip, scenario, editor, webhooks, createTray, scenarioStatus, logEntries, setCliMissing,
  saveScenarios, legacyScenarios }) {
  const devPreview = path.basename(process.env.RELENTLESS_CAPTURE) === 'dev-preview';
  class TestTray extends EventEmitter {
    constructor(image) { super(); assert.equal(image.isEmpty(), false); }
    isDestroyed() { return false; }
    setImage(image) { this.image = image; }
    setToolTip(text) { this.tip = text; }
    popUpContextMenu(nativeMenu) { this.menu = nativeMenu; }
    destroy() {}
  }
  const tray = createTray(TestTray);
  const native = (label) => {
    tray.emit('right-click');
    const item = tray.menu.items.find((candidate) => candidate.label === label);
    assert.ok(item, label);
    return item;
  };
  const page = (js) => win.webContents.executeJavaScript(js);
  const scenarioPage = (js) => scenario.webContents.executeJavaScript(js);
  const scenarioAlignment = () => scenarioPage("getComputedStyle(document.querySelector('#viewport')).justifyContent");
  const sideOfScenario = () => {
    const label = scenario.getBounds();
    const widget = win.getBounds();
    assert.equal(label.y, widget.y);
    assert.equal(label.height, widget.height);
    const side = label.x < widget.x ? 'left' : 'right';
    const overlap = side === 'left' ? label.x + label.width - widget.x : widget.x + widget.width - label.x;
    assert.ok(Math.abs(overlap - 9) <= 1, `scenario overlap: ${overlap}px`);
    return side;
  };
  // first use (user 12-10): a new install has no scenario; a rest on the widget says what a click does, and the click
  // opens the settings window, whose empty list offers the two examples
  const tipText = async () => {
    const window = lockTip();
    return window?.isVisible() ? window.webContents.executeJavaScript('document.querySelector("#tip").textContent') : null;
  };
  assert.deepEqual(cfg().scenarios, undefined);
  assert.equal(await scenarioPage("document.querySelector('#name').textContent"), '');
  await capture(scenario, 'firstuse-scenario');
  const home = win.getBounds();
  cursor({ x: home.x + home.width / 2, y: home.y + home.width / 2 });
  await until(async () => await tipText() === '클릭 시나리오 설정 · 우클릭 메뉴', 'idle tooltip with nothing to run');
  await capture(lockTip(), 'firstuse-tip');
  const firstClick = (type) => win.webContents.sendInputEvent({ type, x: home.width / 2, y: home.width / 2, button: 'left', clickCount: 1 });
  firstClick('mouseDown');
  firstClick('mouseUp');
  const firstSettings = await until(() => editor.window()?.isVisible() && editor.window(), 'a click with nothing to run opens the settings');
  const firstPage = (js) => firstSettings.webContents.executeJavaScript(js);
  await until(() => firstPage("!!document.querySelector('#empty') && !document.querySelector('#empty').hidden"), 'empty settings');
  assert.equal(await tipText(), null, 'the tooltip goes with the click');
  assert.deepEqual(await firstPage("[...document.querySelectorAll('#empty .example')].map((b) => b.textContent)"),
    ['예시: 강철괴 800 비축', '예시: 옷감+ 72개 비축']);
  assert.equal(await firstPage("document.querySelector('#drop-hint').hidden"), true);
  await capture(firstSettings, 'firstuse-settings');
  await firstPage("document.querySelector('#empty .example').click()");
  assert.deepEqual(await firstPage("[document.querySelector('#name').value, document.querySelector('#empty').hidden, document.querySelectorAll('.goal-row').length]"),
    ['강철괴 800 비축', true, 1]);
  await capture(firstSettings, 'firstuse-example');
  await firstPage("document.querySelector('#cancel').click()");
  await until(() => !editor.window(), 'first-use settings closed');
  assert.deepEqual(cfg().scenarios, undefined, 'cancel keeps the empty start');
  saveScenarios(legacyScenarios());
  await until(() => scenarioPage("document.querySelector('#name').textContent === '강철괴 800 비축'"), 'examples saved');
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal(await tipText(), null, 'no tooltip again until the cursor leaves the widget');
  cursor({ x: home.x - 400, y: home.y - 400 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  cursor({ x: home.x + home.width / 2, y: home.y + home.width / 2 });
  await until(async () => await tipText() === '클릭 실행 · 우클릭 메뉴', 'idle tooltip with goals');
  await capture(lockTip(), 'idle-tip');
  cursor({ x: home.x - 400, y: home.y - 400 });
  await until(async () => await tipText() === null, 'idle tooltip leaves with the cursor');

  assert.equal(win.isFocusable(), false);
  assert.equal(scenario.isFocusable(), false);
  assert.equal(sideOfScenario(), 'left');
  assert.equal(await scenarioAlignment(), 'flex-end');
  assert.equal(await scenarioPage("getComputedStyle(document.querySelector('#viewport'), '::before').content"), 'none');
  assert.equal(await scenarioPage("document.querySelector('#viewport').clientWidth"), 100);
  assert.equal(await scenarioPage("document.querySelector('#name').textContent"), '강철괴 800 비축');
  assert.equal(await scenarioPage("document.querySelector('#progress').hidden"), true);
  const ellipsis = `(() => {
    const name = document.querySelector('#name');
    const original = name.textContent;
    name.textContent = original.repeat(6);
    const ellipsis = name.scrollWidth > name.clientWidth && name.clientWidth <= 100 && getComputedStyle(name).textOverflow === 'ellipsis';
    name.textContent = original;
    return ellipsis;
  })()`;
  assert.equal(await scenarioPage(ellipsis), true);
  assert.equal(await scenarioPage("getComputedStyle(document.querySelector('#name')).filter"), 'none');
  const scenarioShadow = "getComputedStyle(document.querySelector('#name')).textShadow";
  const outline = await scenarioPage(scenarioShadow);
  assert.match(outline, /rgba\(0, 0, 0, 0\.75\)/);
  await capture(scenario, 'scenario-idle');
  const initialBounds = win.getBounds();
  assert.equal(initialBounds.width, 48);
  assert.equal(initialBounds.height, 48);
  assert.equal(await page("document.querySelectorAll('#root button, #lockbtn').length"), 1);
  assert.equal(await page("document.querySelector('#switch').getAttribute('aria-pressed')"), 'false');
  await capture(win, 'idle');
  assert.deepEqual(tray.image.getSize(), { width: 16, height: 16 });
  assert.deepEqual(tray.image.getScaleFactors().sort(), [1, 2]);
  tray.emit('click');
  assert.equal(win.isVisible(), false);
  assert.equal(scenario.isVisible(), false);
  assert.match(tray.tip, /숨김/);
  native(devPreview ? '시나리오 미리보기' : '활성화').click();
  await until(() => win.isVisible(), 'activation reveals the widget');
  await until(() => page("document.body.classList.contains('active')"), 'activation from tray');
  tray.emit('click');
  assert.equal(win.isVisible(), true);
  assert.equal(native('위젯 숨기기').enabled, false);
  native('중지').click();
  await until(() => page("!document.body.classList.contains('active')"), 'stop from tray');

  const input = (type, x, y, button = 'left') => win.webContents.sendInputEvent({ type, x, y, button, clickCount: 1 });
  const center = initialBounds.width / 2;
  const click = (button = 'left') => { input('mouseDown', center, center, button); input('mouseUp', center, center, button); };
  click('right');
  const card = await until(() => menu()?.isVisible() && !menu().webContents.isLoading() && menu().getOpacity() === 1 && menu(), 'right-click menu');
  const menuPage = (js) => card.webContents.executeJavaScript(js);
  assert.equal(card.isFocusable(), false);
  const expected = ['자동 잠금', '개발 버전입니다', '알림'];
  const labels = await until(async () => {
    const copy = await menuPage('document.body.textContent');
    return copy.includes('자동 잠금') && copy;
  }, 'menu content');
  for (const label of expected) assert.ok(labels.includes(label), labels);
  const groups = ['극악무도한 자동화', '활성화', '시나리오 선택', '웹훅 등록', '커넥터 위치 지정…', ...(devPreview ? ['시나리오 미리보기'] : []),
    '|', '위젯 숨기기', '배율', '자동 잠금', '알림', '|', '업데이트', '|', '아이콘'];
  assert.deepEqual(await menuPage(`Array.from(document.querySelectorAll('#rows > *'), row =>
    row.classList.contains('sep') ? '|' : row.classList.contains('bar') ? '아이콘' : row.querySelector('.label').textContent)`), groups);
  tray.emit('right-click');
  const trayGroups = groups.slice(0, -1);
  assert.deepEqual(tray.menu.items.slice(0, trayGroups.length).map((item) => item.type === 'separator' ? '|' : item.label.split(' · ')[0]), trayGroups);
  click('right');
  await until(() => card.getOpacity() === 1, 'overlay menu after checking tray groups');
  assert.ok(!labels.includes('잠금 때 작게'));
  assert.ok(await menuPage("document.querySelector('[aria-label=종료]') !== null"));
  for (const label of ['위치 초기화', '알림 등급', '시험 알림']) {
    assert.ok(await menuPage(`document.querySelector('[aria-label="${label}"]') !== null`));
  }
  assert.ok(await menuPage("document.querySelector('[aria-label=\"부팅 시 자동 실행\"]').classList.contains('disabled')"));
  assert.equal(await menuPage("document.querySelector('[aria-label=\"업데이트 확인\"]')"), null);
  await menuPage("window.ctx.pick('autostart', 'on')");
  await until(() => card.getOpacity() === 0, 'disabled action has been handled');
  assert.equal(cfg().autostart, undefined);
  click('right');
  await until(() => card.getOpacity() === 1, 'menu after disabled action');
  await capture(card, 'menu');
  await menuPage("window.ctx.pick('lock-auto')");
  await until(() => cfg().lock, 'auto-lock preference');
  await menuPage("window.ctx.pick('__close')");
  await until(() => card.getOpacity() === 0, 'menu closed');

  // 커넥터를 찾지 못할 때 (user 12-06): after a run that ended so, the ⚠ line first (opens the picker); "지정: <경로>"
  setCliMissing(true, 'D:\\Games\\MabinogiMobile\\MabinogiMobile_CLI.exe');
  click('right');
  await until(() => card.getOpacity() === 1, 'menu (no connector)');
  await until(() => menuPage("(document.querySelector('#rows > .row')?.textContent || '').trim() === '⚠ AI 커넥터를 찾지 못했습니다'"), 'the ⚠ line first');
  assert.equal(await menuPage("document.querySelector('#rows > .row').classList.contains('warn')"), true);
  await menuPage("[...document.querySelectorAll('#rows > .row')].find((r) => r.textContent.trim() === '커넥터 위치 지정…').dispatchEvent(new MouseEvent('mouseenter'))");
  await until(() => menuPage("document.getElementById('hint').textContent.startsWith('지정: D:')"), '지정: <경로>');
  await capture(card, 'menu-noexe');
  await menuPage("window.ctx.pick('__close')");
  await until(() => card.getOpacity() === 0, 'menu closed');
  setCliMissing(false, null);

  click();
  await until(() => page("document.body.classList.contains('active')"), 'active after click');
  await until(() => scenarioPage("document.querySelector('#name').getAnimations().length > 0"), 'scenario glow starts');
  await until(() => scenarioPage("document.querySelector('#progress').getAttribute('aria-valuenow') === '64'"), 'scenario progress appears');
  assert.deepEqual(await scenarioPage(`(() => {
    const line = document.querySelector('#progress');
    const text = document.querySelector('#name');
    const fill = getComputedStyle(line.firstElementChild);
    return [line.getBoundingClientRect().height, line.getBoundingClientRect().top > text.getBoundingClientRect().bottom,
      fill.backgroundColor, fill.boxShadow !== 'none', line.style.getPropertyValue('--progress')];
  })()`), [1, true, 'rgb(255, 255, 255)', true, '0.64']);
  assert.equal(await scenarioAlignment(), 'flex-end');
  assert.equal(await scenarioPage(ellipsis), true);
  assert.equal(await scenarioPage(scenarioShadow), 'none');
  const arrowGlowDuration = await page("document.querySelector('svg').getAnimations().find(a => a.animationName === 'glow').effect.getTiming().duration");
  assert.deepEqual(await scenarioPage(`(() => {
    const name = document.querySelector('#name');
    const animations = name.getAnimations();
    const glow = animations[0];
    const duration = glow.effect.getTiming().duration;
    glow.pause();
    glow.currentTime = 0;
    const low = getComputedStyle(name).filter;
    glow.currentTime = duration * .42;
    return [animations.map(a => a.animationName), duration, getComputedStyle(name).transform, low !== getComputedStyle(name).filter];
  })()`), [['glow'], arrowGlowDuration, 'none', true]);
  await capture(scenario, 'scenario-active');
  assert.deepEqual(await page(`(() => {
    const arrow = document.querySelector('#switch svg');
    const animations = arrow.getAnimations();
    const animation = animations.find(a => a.animationName === 'turn');
    const pulse = animations.find(a => a.animationName === 'glow');
    animation.pause(); pulse.pause();
    const positions = [330, 1100, 1500].map(t => { animation.currentTime = t; return getComputedStyle(arrow).transform; });
    pulse.currentTime = 0;
    const low = getComputedStyle(arrow).filter;
    animation.currentTime = 330;
    pulse.currentTime = 650;
    return [positions[0] === positions[1], positions[1] === positions[2], low !== getComputedStyle(arrow).filter];
  })()`), [false, true, true]);
  await capture(win, 'active');
  if (devPreview) {
    native('인게임 팝업 차단 미리보기').click();
    await until(() => page("document.body.classList.contains('blocked')"), 'in-game popup blocks the widget preview');
    assert.equal(await scenarioPage("document.querySelector('#name').getAnimations()[0].animationName"), 'blocked-glow');
    const blockedAnimation = await page(`(() => {
      const arrow = document.querySelector('svg');
      const rebound = arrow.getAnimations().find(a => a.animationName === 'rebound');
      rebound.pause();
      rebound.currentTime = 300;
      const turning = new DOMMatrix(getComputedStyle(arrow).transform).a;
      rebound.currentTime = 650;
      return [rebound.effect.getTiming().duration, turning < 0, new DOMMatrix(getComputedStyle(arrow).transform).a];
    })()`);
    assert.deepEqual(blockedAnimation, [680, true, 1]);
    await page(`(() => {
      const [rebound, glow] = document.querySelector('svg').getAnimations();
      rebound.currentTime = 235;
      glow.pause(); glow.currentTime = 286;
    })()`);
    await capture(win, 'blocked');
    native('인게임 팝업 차단 미리보기').click();
    await until(() => page("document.body.classList.contains('active') && !document.body.classList.contains('blocked')"), 'popup preview recovers');
  } else {
    tray.emit('right-click');
    assert.ok(!tray.menu.items.some((item) => item.label.includes('미리보기')));
  }
  const outside = { x: -5000, y: -5000 };
  cursor(outside);
  const now = Date.now();
  lock.sample(outside, now);
  lock.sample(outside, now + 4000);
  assert.equal(lock.locked(), false, 'active always remains stoppable');

  click();
  await until(() => page("!document.body.classList.contains('active')"), 'inactive after second click');
  await until(() => scenarioPage("document.querySelector('#name').getAnimations().length === 0"), 'scenario glow stops');
  assert.equal(await scenarioPage(scenarioShadow), outline);
  assert.equal(await scenarioPage("document.querySelector('#progress').hidden"), true);
  lock.sample(outside, now + 8000);
  await until(() => page("document.body.classList.contains('locked')"), 'inactive auto-locks');
  assert.deepEqual(win.getBounds(), initialBounds);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await capture(win, 'locked');
  assert.ok(!lockTip()?.isVisible(), 'a stationary lock does not open a tooltip');
  const mid = { x: initialBounds.x + center, y: initialBounds.y + center };
  const started = Date.now();
  const swing = (offset, index) => {
    const point = { x: mid.x, y: mid.y + offset };
    cursor(point);
    lock.sample(point, started + index * 60);
  };
  [0, 35, -35, 35].forEach(swing);
  const hint = await until(() => lockTip()?.isVisible() && lockTip(), 'shake help shows a tooltip');
  assert.equal(hint.isFocusable(), false);
  assert.equal(await hint.webContents.executeJavaScript("document.querySelector('#tip').textContent"), '마우스를 흔들어 해제하세요');
  assert.equal(await page("document.querySelector('#lock-help').getBoundingClientRect().width"), 0);
  assert.equal(await page("getComputedStyle(document.querySelector('#lockhint .lt')).display"), 'none');
  const hintBounds = hint.getBounds();
  const cardRect = await hint.webContents.executeJavaScript("document.querySelector('#tip').getBoundingClientRect().toJSON()");
  assert.equal(cardRect.left, 20);
  assert.equal(cardRect.top, 16);
  assert.ok(hintBounds.width - cardRect.right >= 20);
  assert.ok(hintBounds.height - cardRect.bottom >= 28);
  assert.ok(hintBounds.x + cardRect.right <= initialBounds.x || hintBounds.x + cardRect.left >= initialBounds.x + initialBounds.width);
  await capture(hint, 'lock-tooltip');
  swing(-35, 4);
  swing(35, 5);
  await until(() => !hint.isVisible(), 'lock tooltip hides after the shake unlocks');
  swing(35, 16);
  assert.equal(lock.locked(), false);
  assert.deepEqual(win.getBounds(), initialBounds);

  const area = screen.getPrimaryDisplay().workArea;
  const cardOf = (window) => toCard(window.getBounds(), window.webContents.getZoomFactor());
  const assertCentered = (window, anchor) => {
    const card = cardOf(window);
    assert.ok(Math.abs(card.x + card.width / 2 - anchor.x - anchor.width / 2) <= 2, 'dialog horizontal center');
    assert.ok(Math.abs(card.y + card.height / 2 - anchor.y - anchor.height / 2) <= 2, 'dialog vertical center');
  };
  native('시나리오 선택').click();
  const noGameSettings = await until(() => editor.window()?.isVisible() && editor.window(), 'settings without a game');
  assertCentered(noGameSettings, area);
  noGameSettings.close();
  await until(() => !editor.window(), 'settings without a game closed');
  const g = { x: area.x + 20, y: area.y + 20, width: Math.min(area.width - 40, 900), height: Math.min(area.height - 40, 650) };
  const physical = screen.dipToScreenRect(null, g);
  setGame([physical.x, physical.y, physical.width, physical.height]);
  const before = win.getBounds();
  async function dragTo(edge, point, landed) {
    const from = win.getBounds();
    cursor({ x: from.x + center, y: from.y + center });
    input('mouseDown', center, center);
    input('mouseMove', center + 9, center);
    await until(() => dock.active(), 'mouse movement starts a shared dock drag');
    cursor(point);
    await until(() => landed(win.getBounds()), `drag reaches ${edge} edge`);
    input('mouseUp', center + 9, center);
    await until(() => cfg().dock === edge && !dock.active(), `drop docks ${edge} and saves`);
  }
  await dragTo('left', { x: g.x + center + 4, y: before.y + center }, (b) => b.x < g.x + 30);
  assert.equal(sideOfScenario(), 'right');
  assert.equal(await scenarioAlignment(), 'flex-start');
  const midX = g.x + g.width / 2;
  const midY = g.y + g.height / 2;
  await dragTo('top', { x: midX, y: g.y - 48 }, (b) => b.y < g.y + 30);
  assert.equal(cfg().scenarioDockSide, 'left');
  assert.equal(sideOfScenario(), 'right');
  assert.equal(await scenarioAlignment(), 'flex-start');
  await dragTo('right', { x: g.x + g.width + 48, y: midY }, (b) => b.x + b.width > g.x + g.width - 30);
  assert.equal(sideOfScenario(), 'left');
  await dragTo('bottom', { x: midX, y: g.y + g.height + 48 }, (b) => b.y + b.height > g.y + g.height - 30);
  assert.equal(cfg().scenarioDockSide, 'right');
  assert.equal(sideOfScenario(), 'left');
  assert.equal(await scenarioAlignment(), 'flex-end');
  assert.equal(await page("document.body.classList.contains('active')"), false, 'drag is not a click');

  native('위치 초기화').click();
  assert.equal(Object.hasOwn(cfg(), 'dock'), false);
  assert.equal(win.getBounds().x, before.x);
  const position = (name) => native('알림').submenu.items.find((item) => item.label === name);
  position('아래').click();
  assert.equal(cfg().toast.pos, 'bottom');
  native('시험 알림').click();
  const bubble = await until(() => toast().isVisible() && toast(), 'test toast from tray');
  assert.ok(bubble.getBounds().y > g.y + g.height / 2);
  await capture(bubble, 'toast');
  position('끔').click();
  await until(() => !bubble.isVisible(), 'turning notifications off clears the toast');
  assert.equal(native('시험 알림').enabled, false);
  click('right');
  await until(() => card.getOpacity() === 1, 'toast settings in the overlay menu');
  await menuPage("window.ctx.pick('toast-pos', 'center'); window.ctx.pick('toast-min', 'warn')");
  await until(() => cfg().toast.pos === 'center' && cfg().toast.min === 'warn', 'shared overlay settings');
  assert.equal(position('가운데').checked, true);
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.RELENTLESS_PAGE_TEST, 'overlay.json'), 'utf8'));
  assert.deepEqual(saved.toast, { on: true, pos: 'center', min: 'warn' });
  assert.equal(Object.hasOwn(saved, 'dock'), false);

  click('right');
  await until(() => card.getOpacity() === 1, 'reopen menu');
  await menuPage("window.ctx.pick('applog')");
  const logs = await until(() => BrowserWindow.getAllWindows().find((window) =>
    window.isVisible() && !window.webContents.isLoading() && window.webContents.getURL().endsWith('/applog.html')), 'app log opens');
  await until(() => logs.webContents.executeJavaScript("document.body.textContent.includes('비활성화했습니다')"), 'state change is logged');
  logs.close();
  await menuPage("window.ctx.pick('__close')");

  const openSettings = async () => {
    native('시나리오 선택').click();
    const modal = await until(() => editor.window()?.isVisible() && editor.window(), 'scenario settings');
    return (js) => modal.webContents.executeJavaScript(js);
  };
  const setScale = (value) => native(`배율 · ${cfg().scale}%`).submenu.items.find((item) => item.label === `${value}%`).click();
  const zoomIs = (window, expected) => Math.abs(window.webContents.getZoomFactor() - expected) < .001;
  for (const percent of [70, 150, 110]) {
    setScale(percent);
    assert.ok(zoomIs(win, percent / 100));
    assert.ok(zoomIs(scenario, percent / 100));
    const overlay = win.getBounds();
    const label = scenario.getBounds();
    assert.ok(Math.abs(overlay.width - Math.round(48 * percent / 100)) <= 1);
    const rootHeight = await page("document.querySelector('#root').getBoundingClientRect().height");
    assert.ok(Math.abs(rootHeight * percent / 100 - Math.round(48 * percent / 100)) <= 1);
    assert.equal(label.height, overlay.height);
    assert.ok(Math.abs(label.width - percent) <= 1);
  }
  click('right');
  await until(() => card.getOpacity() === 1 && zoomIs(card, 1.1), 'menu opens at the saved scale');
  await menuPage("document.querySelector('.row.stepper .icon-btn:last-child').click()");
  await until(() => cfg().scale === 120 && zoomIs(win, 1.2), 'common stepper changes the scale');
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.RELENTLESS_PAGE_TEST, 'overlay.json'), 'utf8')).scale, 120);
  setScale(100);

  // 웹훅 등록 (user 2026-12-01): over the game window's middle; + 추가 → 디스코드; the address hidden until 보기; a wrong
  // address is refused with no address in the text; 시험 보내기 (no network in a page test); 저장 → webhooks.json only
  native('웹훅 등록').click();
  const hookWin = await until(() => webhooks.window()?.isVisible() && !webhooks.window().webContents.isLoading() && webhooks.window(), 'webhook dialog');
  const hookPage = (js) => hookWin.webContents.executeJavaScript(js);
  assertCentered(hookWin, g);
  await until(() => hookPage("!document.querySelector('#empty').hidden && document.querySelector('#add-menu').children.length === 1"), 'webhook dialog empty');
  await hookPage("document.querySelector('#add').click(); document.querySelector('#add-menu button').click()");
  assert.deepEqual(await hookPage("[document.querySelector('#type').textContent, document.querySelector('#url').type, document.querySelectorAll('.hook-row').length]"),
    ['디스코드', 'password', 1]);
  const typeIn = (id, value) => hookPage(`(() => { const e = document.querySelector('${id}'); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input')); })()`);
  await typeIn('#url', 'https://example.com/hook');
  await hookPage("document.querySelector('#save').click()");
  await until(() => hookPage("document.querySelector('#status').textContent.includes('디스코드 웹훅 주소')"), 'a wrong address is refused');
  assert.equal(await hookPage("document.querySelector('#status').textContent.includes('example.com')"), false);
  const hookUrl = `https://discord.com/api/webhooks/123456789012345678/${'a'.repeat(68)}`;
  assert.equal(await hookPage("document.querySelector('#status').textContent"), '디스코드 웹훅 주소(https://discord.com/api/webhooks/…)를 확인해 주세요.');
  await typeIn('#url', hookUrl.replace('discord.com', 'discordapp.com'));     // the old form, kept as discord.com
  assert.equal(await hookPage("document.querySelector('#status').textContent"), '', 'typing clears the refusal');
  await typeIn('#name', '길드 알림');
  await hookPage("document.querySelector('#reveal').click()");
  assert.equal(await hookPage("document.querySelector('#url').type"), 'text');
  await hookPage("document.querySelector('#test').click()");
  await until(() => hookPage("document.querySelector('#test-status').classList.contains('ok')"), 'test send answered');
  await capture(hookWin, 'webhooks');
  await hookPage("document.querySelector('#save').click()");
  await until(() => !webhooks.window(), 'webhook dialog saved and closed');
  const savedHooks = JSON.parse(fs.readFileSync(path.join(process.env.RELENTLESS_PAGE_TEST, 'webhooks.json'), 'utf8'));
  assert.deepEqual(savedHooks.hooks.map((h) => [h.type, h.name, h.url, h.on]), [['discord', '길드 알림', hookUrl, true]]);
  assert.equal(fs.readFileSync(path.join(process.env.RELENTLESS_PAGE_TEST, 'overlay.json'), 'utf8').includes('discord.com'), false);
  assert.ok(!logEntries().some((entry) => JSON.stringify(entry).includes('discord.com')), 'no address in the app log');

  let settingsPage = await openSettings();
  assertCentered(editor.window(), g);
  await until(() => settingsPage("document.querySelector('#scenarios').value === '강철괴 800 비축'"), 'scenario picker initialized');
  await settingsPage("document.querySelector('#scenario-picker .search-toggle').click()");
  assert.deepEqual(await settingsPage("Array.from(document.querySelectorAll('#scenario-results [role=option]'), option => option.textContent)"),
    ['강철괴 800 비축', '옷감+ 72개 비축']);
  await settingsPage("document.querySelector('#scenario-picker .search-toggle').click()");
  await capture(editor.window(), 'scenario-settings');
  const settingsBounds = editor.window().getBounds();
  editor.window().setBounds({ ...settingsBounds, x: settingsBounds.x + 24 });
  await settingsPage(`(() => { document.querySelector('#new').click();
    const name = document.querySelector('#name');
    name.value = '강철괴 950 비축'; name.dispatchEvent(new Event('input'));
    const transfer = new DataTransfer();
    document.querySelector('#stockpile').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
    document.querySelector('#goals').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer })); })()`);
  const goal = await until(() => editor.goalWindow()?.isVisible() && editor.goalWindow(), 'stockpile goal modal after dropping template');
  assertCentered(goal, cardOf(editor.window()));
  assert.equal(goal.getParentWindow(), editor.window());
  setScale(110);
  assert.ok(zoomIs(editor.window(), 1.1) && zoomIs(goal, 1.1));
  setScale(100);
  const goalPage = (js) => goal.webContents.executeJavaScript(js);
  // 아이템 선택 (user 12-07): the item button opens the modal over the goal card; the pick comes back to the goal card
  const itemName = () => goalPage("document.querySelector('#item-name').textContent");
  await until(async () => await itemName() === '강철괴', 'goal item initialized');
  const openPicker = async () => {
    await goalPage("document.querySelector('#item').click()");
    const picker = await until(() => editor.pickerWindow()?.isVisible() && editor.pickerWindow(), 'item picker over the goal card');
    const page = (js) => picker.webContents.executeJavaScript(js);
    await until(() => page("document.querySelectorAll('#list .opt').length > 0"), 'item picker list');
    return [picker, page];
  };
  const search = (page, text) => page(`(() => { const s = document.querySelector('#search');
    s.value = ${JSON.stringify(text)}; s.dispatchEvent(new Event('input', { bubbles: true }));
    return [...document.querySelectorAll('#list .opt .n')].map((n) => n.textContent); })()`);
  const pickItem = async (name) => {
    const [, page] = await openPicker();
    await search(page, name);
    await page(`(() => { const row = [...document.querySelectorAll('#list .opt')].find((r) => r.querySelector('.n').textContent === ${JSON.stringify(name)});
      row.click(); document.querySelector('#choose').click(); })()`);
    await until(() => !editor.pickerWindow(), 'picker closed after a pick');
    await until(async () => await itemName() === name, `goal item is ${name}`);
  };
  {
    const [picker, page] = await openPicker();
    assertCentered(picker, cardOf(goal));
    assert.equal(picker.getParentWindow(), goal);
    assert.equal(await page("document.querySelector('[role=tab][aria-selected=true]').firstChild.textContent"), '가공');
    assert.equal(await page("document.querySelector('[role=option][aria-selected=true] .n').textContent"), '강철괴');
    const found = await search(page, '상급');
    // typing goes to 전체; the type counts are the search's (user 12-07)
    assert.equal(await page("document.querySelector('[role=tab][aria-selected=true]').firstChild.textContent"), '전체');
    assert.equal(await page("Number(document.querySelector('[role=tab] span').textContent.replace(/,/g, ''))"), found.length);
    for (const name of ['상급 가죽', '상급 목재', '상급 옷감']) assert.ok(found.includes(name), name);
    await capture(picker, 'item-picker');
    // equipment in a 비축 goal: dimmed with ⓘ, the hint line, 고르기 off (user 12-07)
    await search(page, '크레센트 엣지소드S');
    assert.deepEqual(await page(`(() => { const row = document.querySelector('#list .opt');
      row.click();
      return [row.classList.contains('off'), !!row.querySelector('.info'), document.querySelector('#hint').hidden,
        document.querySelector('#hint').textContent, document.querySelector('#choose').disabled]; })()`),
      [true, true, false, 'ⓘ 장비는 개수를 셀 수 없어 비축 목표로 고를 수 없습니다 · 횟수 수행 목표를 사용해 주세요', true]);
    await capture(picker, 'item-picker-equipment');
    // arrows and Enter pick; Escape clears the search first, then closes
    assert.deepEqual(await search(page, '합금강'), ['합금강괴']);
    picker.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    await until(() => !editor.pickerWindow(), 'Enter picks');
    await until(async () => await itemName() === '합금강괴', 'Enter picked 합금강괴');
    const [, again] = await openPicker();
    await search(again, '없는 품목');
    assert.equal(await again("document.querySelector('#empty').hidden"), false);
    editor.pickerWindow().webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await until(() => again("document.querySelector('#search').value === ''"), 'Escape clears the search');
    editor.pickerWindow().webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await until(() => !editor.pickerWindow(), 'the second Escape closes the picker');
    assert.equal(await itemName(), '합금강괴');
    assert.ok(goal.isVisible());
  }
  const selectGoalItem = async (id) => {
    await pickItem(ITEMS[id].label);
    return goalPage("[...document.querySelectorAll('#options input[type=checkbox]')].map((input) => input.value)");
  };
  assert.deepEqual(await selectGoalItem('campfire-kit'), ['branch', 'log-plus', 'stone']);
  assert.deepEqual(await selectGoalItem('grenade-part'), ['gear-part', 'mana-herb']);
  assert.deepEqual(await goalPage(`(() => {
    const field = document.querySelector('input[value=gear-part]');
    field.click();
    return [field.disabled, field.checked, field.labels[0].textContent];
  })()`), [true, false, '분해된 장비 부품 (채집 불가)']);
  assert.match(await goalPage("document.querySelector('#material-note').textContent"), /협곡의 마나석·연금술 부스러기/);
  await capture(goal, 'scenario-goal-grenade');
  await selectGoalItem('campfire-kit');
  assert.deepEqual(await goalPage(`(() => {
    document.querySelector('#quantity').value = '10';
    const container = document.querySelector('#options');
    const fields = document.querySelector('#goal-fields');
    const branch = container.querySelector('[data-material=branch]');
    const stone = container.querySelector('[data-material=stone]');
    const hidden = branch.hidden && stone.hidden;
    container.querySelector('input[value=branch]').click();
    container.querySelector('input[value=stone]').click();
    branch.querySelector('input[value=fast]').click();
    stone.querySelector('input[value=optimal]').click();
    container.scrollTop = container.scrollHeight;
    return [hidden, branch.querySelector(':checked').value, stone.querySelector(':checked').value,
      container.scrollTop > 0, stone.lastElementChild.getBoundingClientRect().bottom <= container.getBoundingClientRect().bottom,
      fields.scrollHeight === fields.clientHeight];
  })()`), [true, 'fast', 'optimal', true, true, true]);
  await capture(goal, 'scenario-goal-gathering');
  assert.deepEqual(await selectGoalItem('wood-plus'), ['sap', 'wood', 'log']);
  assert.deepEqual(await goalPage(`(() => {
    document.querySelector('input[value=sap]').click();
    return [...document.querySelectorAll('[data-material=sap] input')].map((input) => input.value);
  })()`), ['direct', 'optimal']);
  await capture(goal, 'scenario-goal-wood');
  assert.deepEqual(await goalPage(`(() => {
    const log = document.querySelector('input[value=log]');
    const group = document.querySelector('[data-material=log]');
    const disabled = log.disabled && group.hidden;
    document.querySelector('input[value=sap]').click();
    document.querySelector('input[value=wood]').click();
    log.click();
    const choices = [...group.querySelectorAll('input')].map((input) => input.value);
    group.querySelector('input[value=optimal]').click();
    return [disabled, group.hidden, choices, group.querySelector(':checked').value];
  })()`), [true, false, ['direct', 'optimal'], 'optimal']);
  await capture(goal, 'scenario-goal-logs');
  assert.deepEqual(await selectGoalItem('leather-plus'), ['tannin', 'leather', 'hide']);
  assert.deepEqual(await goalPage(`(() => {
    document.querySelector('input[value=tannin]').click();
    document.querySelector('input[value=leather]').click();
    const hide = document.querySelector('input[value=hide]');
    hide.click();
    const options = document.querySelector('#options');
    options.scrollTop = options.scrollHeight;
    return [hide.disabled, hide.checked, hide.labels[0].textContent,
      hide.labels[0].getBoundingClientRect().bottom <= options.getBoundingClientRect().bottom,
      ...Array.from(document.querySelectorAll('[data-material=tannin] input'), (input) => input.value)];
  })()`), [true, false, '생가죽 (채집 불가)', true, 'direct', 'optimal', 'fast']);
  await capture(goal, 'scenario-goal-leather');
  assert.deepEqual(await selectGoalItem('upper-leather'), ['upper-hide', 'tannin', 'leather-plus', 'leather', 'hide']);
  assert.deepEqual(await selectGoalItem('upper-wood'), ['upper-log', 'sap', 'wood-plus', 'wood', 'log']);
  assert.deepEqual(await selectGoalItem('upper-cloth'), ['upper-wool', 'wool', 'cloth-plus', 'cloth']);
  assert.deepEqual(await selectGoalItem('alloy-steel'), ['copper', 'coal', 'steel', 'iron', 'iron-ore']);
  assert.deepEqual(await goalPage(`(() => {
    const field = (value) => document.querySelector('input[value=' + value + ']');
    field('steel').click(); field('iron').click(); field('iron-ore').click();
    const enabled = !field('iron-ore').disabled && field('iron-ore').checked;
    field('steel').click();
    return [enabled, field('iron').disabled, field('iron-ore').disabled, field('iron-ore').checked];
  })()`), [true, true, true, false]);
  await capture(goal, 'scenario-goal-alloy');
  await selectGoalItem('steel');
  assert.equal(await goalPage("document.querySelector('input[value=iron-ore]').disabled"), true);
  await goalPage(`document.querySelector('#quantity').value = '950';
    for (const value of ['coal', 'iron', 'iron-ore']) document.querySelector('input[value='+value+']').click();`);
  await capture(goal, 'scenario-goal');
  assert.deepEqual(await goalPage(`(() => {
    const options = document.querySelector('#options');
    const fields = document.querySelector('#goal-fields');
    const footer = document.querySelector('#row');
    const footerTop = footer.getBoundingClientRect().top;
    const original = options.children.length;
    for (let i = original; i < 7; i++) {
      const row = options.firstElementChild.cloneNode(true);
      row.lastChild.textContent = '예시 재료 ' + (i + 1);
      options.append(row);
    }
    options.scrollTop = 0;
    const visible = () => [...options.children].filter((row) => {
      const limit = options.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      return bounds.top >= limit.top - .5 && bounds.bottom <= limit.bottom + .5;
    });
    const first = visible().length;
    options.scrollTop = options.scrollHeight;
    const last = visible().includes(options.lastElementChild);
    const helper = fields.lastElementChild.getBoundingClientRect();
    const inside = options.getBoundingClientRect().bottom <= helper.top && helper.bottom <= footerTop;
    const stable = footer.getBoundingClientRect().top === footerTop;
    while (options.children.length > original) options.lastElementChild.remove();
    options.scrollTop = 0;
    return [first, last, inside, stable];
  })()`), [5, true, true, true]);
  await goalPage("document.querySelector('#save').click()");
  await until(() => !editor.goalWindow(), 'goal was applied');
  assert.match(await settingsPage("[...document.querySelectorAll('.goal-row .edit')].map((b) => b.title).join(' / ')"), /강철괴 950개 비축/);
  // 횟수 수행 (user 12-07): equipment can be picked; the quantity says 제작 횟수 / 채집 개수; looked at, then cancelled
  await settingsPage("document.querySelector('#count').click()");
  const countGoal = await until(() => editor.goalWindow()?.isVisible() && editor.goalWindow(), 'count goal card');
  const countPage = (js) => countGoal.webContents.executeJavaScript(js);
  assert.equal(await countPage("document.querySelector('#title').textContent"), '목표 설정 · 횟수 수행');
  assert.equal(await countPage("document.querySelector('#basis').hidden"), true);
  {
    await countPage("document.querySelector('#item').click()");
    const picker = await until(() => editor.pickerWindow()?.isVisible() && editor.pickerWindow(), 'picker for a count goal');
    const page = (js) => picker.webContents.executeJavaScript(js);
    await until(() => page("document.querySelectorAll('#list .opt').length > 0"), 'count picker list');
    await page(`(() => { [...document.querySelectorAll('[role=tab]')].find((t) => t.firstChild.textContent === '무기').click();
      const s = document.querySelector('#search'); s.value = '크레센트'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.deepEqual(await page(`(() => { const row = [...document.querySelectorAll('#list .opt')].find((r) => r.querySelector('.n').textContent === '크레센트 엣지소드S');
      row.click(); return [row.classList.contains('off'), document.querySelector('#hint').hidden, document.querySelector('#choose').disabled]; })()`), [false, true, false]);
    await capture(picker, 'item-picker-count');
    await page("document.querySelector('#choose').click()");
    await until(() => !editor.pickerWindow(), 'count picker closed');
  }
  await until(() => countPage("document.querySelector('#item-name').textContent === '크레센트 엣지소드S'"), 'equipment in a count goal');
  assert.equal(await countPage("document.querySelector('#quantity-label').textContent"), '제작 횟수');
  assert.ok((await countPage("[...document.querySelectorAll('#options input')].map((i) => i.value).join(' ')")).includes('a:합금강괴'));
  await countPage("document.querySelector('#quantity').value = '3'");
  await capture(countGoal, 'scenario-goal-count-equipment');
  {
    await countPage("document.querySelector('#item').click()");
    const picker = await until(() => editor.pickerWindow()?.isVisible() && editor.pickerWindow(), 'picker again');
    const page = (js) => picker.webContents.executeJavaScript(js);
    await until(() => page("document.querySelectorAll('#list .opt').length > 0"), 'picker list again');
    await page(`(() => { [...document.querySelectorAll('[role=tab]')].find((t) => t.firstChild.textContent === '채집').click();
      const s = document.querySelector('#search'); s.value = '철 광석'; s.dispatchEvent(new Event('input', { bubbles: true }));
      [...document.querySelectorAll('#list .opt')].find((r) => r.querySelector('.n').textContent === '철 광석').click();
      document.querySelector('#choose').click(); })()`);
    await until(() => !editor.pickerWindow(), 'gather pick closed');
  }
  await until(() => countPage("document.querySelector('#item-name').textContent === '철 광석'"), 'a gathered item in a count goal');
  assert.equal(await countPage("document.querySelector('#quantity-label').textContent"), '채집 개수');
  assert.equal(await countPage("document.querySelector('#materials').hidden"), true);
  await countPage("document.querySelector('#quantity').value = '200'");
  await capture(countGoal, 'scenario-goal-count-gather');
  await countPage("document.querySelector('#cancel').click()");
  await until(() => !editor.goalWindow(), 'count goal cancelled');
  // 아이템 양산 (user 12-10): no quantity, sub steps only, the 예상 줄 (the page test's fixed answer) leaving the goals
  // before; the row sits in the end zone with its kind always shown; removed again before saving
  await settingsPage("document.querySelector('#mass').click()");
  const massGoal = await until(() => editor.goalWindow()?.isVisible() && editor.goalWindow(), 'mass goal card');
  const massPage = (js) => massGoal.webContents.executeJavaScript(js);
  assert.equal(await massPage("document.querySelector('#title').textContent"), '목표 설정 · 아이템 양산');
  assert.deepEqual(await massPage("[document.querySelector('#quantity').hidden, document.querySelector('#basis').hidden, document.querySelector('#estimate').hidden]"),
    [true, true, true]);
  {
    await massPage("document.querySelector('#item').click()");
    const picker = await until(() => editor.pickerWindow()?.isVisible() && editor.pickerWindow(), 'picker for a mass goal');
    const page = (js) => picker.webContents.executeJavaScript(js);
    await until(() => page("document.querySelectorAll('#list .opt').length > 0"), 'mass picker list');
    await page(`(() => { [...document.querySelectorAll('[role=tab]')].find((t) => t.firstChild.textContent === '무기').click();
      const s = document.querySelector('#search'); s.value = '크레센트'; s.dispatchEvent(new Event('input', { bubbles: true }));
      [...document.querySelectorAll('#list .opt')].find((r) => r.querySelector('.n').textContent === '크레센트 엣지소드S').click();
      document.querySelector('#choose').click(); })()`);
    await until(() => !editor.pickerWindow(), 'mass picker closed');
  }
  await until(() => massPage("document.querySelector('#item-name').textContent === '크레센트 엣지소드S'"), 'equipment in a mass goal');
  const massOptions = await massPage("[...document.querySelectorAll('#options input')].map((i) => i.value)");
  assert.ok(massOptions.includes('a:합금강괴') && massOptions.every((id) => /^[ca]:/.test(id)), massOptions.join(' '));
  await massPage("document.querySelector('#options input').click()");
  await until(() => massPage("document.querySelector('#estimate').textContent.startsWith('예상 약 12회')"), 'mass estimate');
  assert.equal(await massPage("document.querySelector('#estimate').textContent"),
    '예상 약 12회 · 날개 약 25개 · 가공 대기 약 6시간 · 앞 목표 재료는 빼고 계산먼저 떨어지는 재료: 철괴');
  await capture(massGoal, 'scenario-goal-mass');
  // the 0회 line (an answer as the main process would send it for an empty stock)
  await massPage("showEstimate({ key: asked, result: { count: 0, short: '동 광석', wings: 0, hours: 0, before: true } })");
  assert.equal(await massPage("document.querySelector('#estimate').textContent"),
    '지금 재고로는 만들 수 없습니다먼저 떨어지는 재료: 동 광석 · 앞 목표가 만들면 실행 때 다시 셉니다');
  await capture(massGoal, 'scenario-goal-mass-zero');
  await massPage("document.querySelector('#save').click()");
  await until(() => !editor.goalWindow(), 'mass goal applied');
  assert.deepEqual(await settingsPage(`(() => {
    const rows = [...document.querySelectorAll('.goal-row')];
    const last = rows.at(-1);
    const kind = last.querySelector('.kind');
    const edit = last.querySelector('.edit');
    // a long name: the name is cut, the kind still shows whole
    last.querySelector('.item').textContent = '아주 긴 이름의 크레센트 엣지소드S 특별 한정판 장비 강화형';
    const shown = kind.getBoundingClientRect().right <= edit.getBoundingClientRect().right + .5 && kind.scrollWidth <= kind.clientWidth + .5;
    return [rows.length, last.classList.contains('mass'), !!last.querySelector('.pin'), kind.textContent, shown];
  })()`), [2, true, true, '양산', true]);
  await capture(editor.window(), 'scenario-settings-mass');
  // the end zone: the stockpile goal cannot move below it
  await settingsPage(`(() => { const move = document.querySelector('.goal-row .move');
    move.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); })()`);
  assert.deepEqual(await settingsPage("[...document.querySelectorAll('.goal-row')].map((r) => r.classList.contains('mass'))"), [false, true]);
  await settingsPage("document.querySelectorAll('.goal-row .remove')[1].click()");
  await settingsPage("document.querySelector('#save').click()");
  await until(() => scenarioPage("document.querySelector('#name').textContent === '강철괴 950 비축'"), 'overlay shows saved scenario');
  const scenarios = JSON.parse(fs.readFileSync(path.join(process.env.RELENTLESS_PAGE_TEST, 'overlay.json'), 'utf8')).scenarios;
  assert.deepEqual(scenarios.entries.find((entry) => entry.id === scenarios.selected).goals,
    [{ type: 'stockpile', item: 'steel', quantity: 950, options: ['coal', 'iron', 'iron-ore'] }]);
  settingsPage = await openSettings();
  await until(() => settingsPage("document.querySelector('#scenarios').value === '강철괴 950 비축'"), 'saved scenario restored');
  await settingsPage(`(() => {
    const input = document.querySelector('#scenarios');
    input.focus();
    input.value = '강철 괴';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.deepEqual(await settingsPage("Array.from(document.querySelectorAll('#scenario-results [role=option]'), option => option.textContent)"),
    ['강철괴 800 비축', '강철괴 950 비축']);
  await capture(editor.window(), 'scenario-settings-search');
  editor.window().webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  await until(() => settingsPage("document.querySelector('#name').value === '강철괴 800 비축'"), 'Enter selects the matching scenario');
  await settingsPage("document.querySelector('#scenario-picker .search-toggle').click()");
  editor.window().webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await until(() => settingsPage("document.querySelector('#scenarios').getAttribute('aria-expanded') === 'false'"), 'Escape closes scenario results');
  await settingsPage("document.querySelector('#scenario-picker .search-toggle').click(); document.querySelector('#scenarios-result-cloth-stock').click(); document.querySelector('#save').click()");
  await until(() => scenarioPage("document.querySelector('#name').textContent === '옷감+ 72개 비축'"), 'selecting another saved scenario updates the overlay');
  await until(() => !editor.window(), 'scenario settings closed');
  settingsPage = await openSettings();
  await until(() => settingsPage("document.querySelector('#scenarios').value === '옷감+ 72개 비축'"), 'selected scenario initialized');
  assert.deepEqual(await settingsPage(`(() => {
    const open = () => document.querySelector('#scenario-picker .search-toggle').click();
    const checked = () => document.querySelector('.goal-row input').checked;
    document.querySelector('#duplicate').click();
    const copyLabel = document.querySelector('#name').value;
    document.querySelector('.goal-row input').click();
    open();
    document.querySelector('#scenarios-result-cloth-stock').click();
    const originalChecked = checked();
    open();
    [...document.querySelectorAll('#scenario-results [role=option]')].find((row) => row.textContent === copyLabel).click();
    return [copyLabel, originalChecked, checked()];
  })()`), ['옷감+ 72개 비축 복제', true, false]);
  await capture(editor.window(), 'scenario-settings-partial');
  await settingsPage("document.querySelector('#save').click()");
  await until(() => !editor.window(), 'duplicated scenario saved');
  const copy = cfg().scenarios.entries.find((entry) => entry.id === cfg().scenarios.selected);
  assert.equal(copy.goals[0].enabled, false);
  editor.openRun(copy);
  assert.equal(editor.isOpen(), false, 'all unchecked goals cannot start a run');
  settingsPage = await openSettings();
  await until(() => settingsPage("document.querySelector('#name').value.endsWith('복제')"), 'duplicate restored');
  await settingsPage("document.querySelector('#delete').click(); document.querySelector('#save').click()");
  await until(() => !editor.window(), 'deleted scenario saved');
  assert.ok(!cfg().scenarios.entries.some((entry) => entry.id === copy.id));

  settingsPage = await openSettings();
  const goalItems = Object.keys(ITEMS).slice(0, 8);
  const reorderedScenario = { id: 'reorder-test', name: '주간 재료 비축', goals: goalItems.map((item, index) => ({
    type: 'stockpile', item, quantity: 901 + index, options: [], ...(index === 0 && { enabled: false }),
  })) };
  editor.window().webContents.send('widget-state', { type: 'scenario-init', items: ITEMS,
    state: { selected: reorderedScenario.id, entries: [...cfg().scenarios.entries, reorderedScenario] } });
  const order = "Array.from(document.querySelectorAll('.goal-row .edit'), button => Number(button.textContent.match(/\\d+/)[0]))";
  await until(() => settingsPage("document.querySelectorAll('.goal-row').length === 8"), 'eight goals rendered');
  assert.deepEqual(await settingsPage(`(() => {
    const list = document.querySelector('#goal-list');
    const bounds = list.getBoundingClientRect();
    const rows = [...list.children];
    const fullyVisible = rows.filter(row => row.getBoundingClientRect().bottom <= bounds.bottom).length;
    const transfer = new DataTransfer();
    const source = rows[0].querySelector('.move');
    const destination = rows[6];
    const clientY = Math.floor(destination.getBoundingClientRect().bottom - 1);
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    destination.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientY }));
    const marked = destination.dataset.dropSide;
    destination.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, clientY }));
    return [fullyVisible, marked, !list.children[6].querySelector('input').checked, list.scrollHeight > list.clientHeight];
  })()`), [7, 'after', true, true]);
  assert.deepEqual(await settingsPage(order), [902, 903, 904, 905, 906, 907, 901, 908]);
  await settingsPage("document.querySelector('#goal-list').scrollTop = 0");
  await capture(editor.window(), 'scenario-settings-seven-goals');
  await settingsPage("document.querySelectorAll('.goal-row .move')[6].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))");
  await settingsPage("document.querySelector('#save').click()");
  await until(() => !editor.window(), 'reordered scenario saved');
  const savedOrder = [902, 903, 904, 905, 906, 901, 907, 908];
  assert.deepEqual(cfg().scenarios.entries.find((entry) => entry.id === reorderedScenario.id).goals.map((goal) => goal.quantity), savedOrder);
  settingsPage = await openSettings();
  await until(() => settingsPage("document.querySelectorAll('.goal-row').length === 8"), 'saved order reopened');
  assert.deepEqual(await settingsPage(order), savedOrder);
  await settingsPage("document.querySelector('#cancel').click()");
  await until(() => !editor.window(), 'reopened scenario settings closed');

  const enabledGoal = { item: 'campfire-kit', gatherModes: { branch: 'fast' } };
  editor.openRun({ name: '캠프파이어 준비', goals: [enabledGoal, { item: 'cloth', enabled: false }] });
  const confirmation = await until(() => BrowserWindow.getAllWindows().find((window) =>
    window.isVisible() && window.webContents.getURL().endsWith('/scenario-run.html')), 'paid run confirmation');
  assertCentered(confirmation, g);
  await until(() => confirmation.webContents.executeJavaScript("document.querySelector('#budget').value === '1000'"),
    'paid run confirmation initialized');
  assert.deepEqual(await confirmation.webContents.executeJavaScript(`(() => {
    const field = document.querySelector('#budget');
    const initial = field.valueAsNumber;
    field.value = '10000';
    const atLimit = field.checkValidity();
    field.value = '10005';
    const exceedsLimit = field.validity.rangeOverflow;
    field.value = String(initial);
    return [initial, atLimit, exceedsLimit];
  })()`), [1000, true, true]);
  await confirmation.webContents.executeJavaScript("window.widget.scenario('run', 10005)");
  assert.ok(await confirmation.webContents.executeJavaScript("document.querySelector('#budget').getBoundingClientRect().bottom <= document.querySelector('#goal-fields').getBoundingClientRect().bottom"));
  assert.equal(await confirmation.webContents.executeJavaScript("document.querySelector('#optimized').hidden"), false);
  assert.equal(await confirmation.webContents.executeJavaScript("document.querySelector('#scenario-title').textContent"),
    '캠프파이어 준비 · 목표 1/2개 실행');
  await capture(confirmation, 'scenario-run');
  await confirmation.webContents.executeJavaScript("document.querySelector('button[type=submit]').click()");
  await until(() => worker?.messages.length, 'only checked goals are sent to Python');
  assert.deepEqual(JSON.parse(worker.messages[0]), { goals: [enabledGoal], budget: 1000 });
  await until(() => page("document.body.classList.contains('active')"), 'activation for work tooltip');
  const at = win.getBounds();
  cursor({ x: at.x + at.width / 2, y: at.y + at.width / 2 });
  const work = ['목재+ (1,240/2,000개) 가공', '목재 (120/762개) 가공', '통나무 (640/2,140개) 채집 중'];
  scenarioStatus({ state: 'running', text: '통나무 · 채집', path: work });
  const workTip = await until(async () => {
    const window = lockTip();
    return window?.isVisible() && await window.webContents.executeJavaScript('document.querySelector("#tip").textContent')
      .then((content) => content === work.join('\n> ')) && window;
  }, 'work tooltip with the dependency chain');
  assert.equal(workTip.isFocusable(), false);
  await capture(workTip, 'tip-work');
  scenarioStatus({ state: 'work', path: ['목재+ (1,240/2,000개) 가공', '목재 (9개) 가공 완료 대기 중 (15m)'] });
  await until(() => workTip.isVisible() && workTip.webContents.executeJavaScript("document.querySelector('#tip').textContent.endsWith('(15m)')"),
    'work tooltip shows the queue countdown');
  await capture(workTip, 'tip-work-wait');
  cursor({ x: at.x - 2, y: at.y - 2 });
  await until(() => !workTip.isVisible(), 'work tooltip dismisses after hover');
  cursor({ x: at.x + at.width / 2, y: at.y + at.width / 2 });
  click();
  await until(() => worker.messages[1] === 'finish' && page("document.body.classList.contains('stopping')"), 'first click schedules a stop');
  assert.equal(await page("document.querySelector('#switch svg').getAnimations().some(a => a.animationName === 'stopping-glow')"), true);
  await capture(win, 'stop-pending');
  click();
  await until(() => worker.messages[2] === 'force', 'second click requests an immediate interruption');
  assert.equal(native('중단 요청 중').enabled, false);
  worker.finish();
  await until(() => page("!document.body.classList.contains('active') && !document.body.classList.contains('stopping')"), 'worker exit clears the warning');
  const reminder = '타닌 가루가 4개 부족합니다. 나뭇가지를 직접 분해해 주세요.';
  scenarioStatus({ state: 'manual', text: reminder });
  const reminderToast = await until(async () => {
    const window = toast();
    return window?.isVisible() && await window.webContents.executeJavaScript('document.querySelector("#stack").textContent')
      .then((content) => content.includes(reminder)) && window;
  }, 'manual decomposition toast');
  assert.ok(logEntries().some((entry) => entry.level === 'warn' && entry.msg === reminder));
  await capture(reminderToast, 'toast-tannin');
  fs.writeFileSync(path.join(process.env.RELENTLESS_PAGE_TEST, 'passed'), 'ok');
  click('right');
  await until(() => card.getOpacity() === 1, 'menu for quit');
  await menuPage("window.ctx.pick('quit')").catch(() => {});
}

module.exports = { run, spawnWorker };
