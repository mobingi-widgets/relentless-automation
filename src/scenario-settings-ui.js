'use strict';

const { BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const cardwin = require('./shared/cardwin');
const placeLib = require('./shared/place');
const model = require('./scenario-model');
// every item the connector lists, with type · grade · recipes (src/catalog.json, user 12-07) - read when first needed
let catalogData = null;
const catalog = () => (catalogData ??= require('./catalog.json'));
// the 가공 work the runner's own recipes use where a product has two (runner/recipes.json: 철괴 = 철괴(철 광석))
const preferred = () => Object.fromEntries(Object.entries(require('./runner/recipes.json'))
  .filter(([, recipe]) => recipe.work).map(([product, recipe]) => [product, recipe.work]));
const RUN_BUDGET = { initial: 1000, max: 10000, step: 5 };

// estimate(goal, before) -> { count, short, wings, hours, before } of a 아이템 양산 goal (main.js: free reads only)
function create({ overlay, gameRect, webPreferences, scale, read, save, start, estimate = null }) {
  let editor, goal, confirm, picker, goalIndex, runGoals;
  const send = (win, type, payload) => win?.webContents.send('widget-state', { type, ...payload });
  const layouts = new WeakMap();

  function openCard({ title, file, parent, width, height, payload, closed }) {
    const { l, r, t, b } = cardwin.MARGIN;
    // the dialogs' rule (shared/place.js, user 2026-12-01): over the overlay = the game window's middle, or the primary
    // monitor's without one / with it minimized; a card opened from a card = that card's middle. Kept inside the work
    // area with room for the shadow.
    const layout = () => {
      const anchor = parent === overlay ? gameRect() : cardwin.toCard(parent.getBounds(), parent.webContents.getZoomFactor());
      const area = placeLib.areaOf(anchor);
      const zoom = Math.min(scale(), area.width / (width + l + r), area.height / (height + t + b));
      const card = placeLib.center(width * zoom, height * zoom, anchor, { pad: Math.ceil(Math.max(l, r, t, b) * zoom) });
      return { zoom, bounds: cardwin.toWindow(card, zoom) };
    };
    const window = new BrowserWindow({ ...layout().bounds, title, parent, modal: true, show: false,
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false,
      skipTaskbar: true, alwaysOnTop: true, webPreferences });
    cardwin.clickThrough(window, { zoom: () => window.webContents.getZoomFactor() });
    window.setAlwaysOnTop(true, 'screen-saver');
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape' && file === 'scenario-run.html') {
        event.preventDefault();
        window.close();
      }
    });
    window.on('closed', closed);
    const place = () => {
      const { zoom, bounds } = layout();
      window.webContents.setZoomFactor(zoom);
      window.setBounds(bounds);
    };
    layouts.set(window, place);
    window.loadFile(path.join(__dirname, file)).then(() => {
      if (window.isDestroyed()) return;
      place();
      send(window, 'scenario-init', payload);
      window.show();
      window.moveTop();
    }).catch(() => { if (!window.isDestroyed()) window.destroy(); });
    return window;
  }

  function open() {
    if (confirm) { confirm.focus(); return; }
    if (editor) { (goal || editor).focus(); return; }
    editor = openCard({ title: '시나리오 설정', file: 'scenario-settings.html', parent: overlay,
      width: 590, height: 540, payload: { state: read(), items: model.ITEMS, examples: model.examples() }, closed: () => { editor = null; } });
  }

  function openRun(entry) {
    if (editor || confirm) { (goal || editor || confirm).focus(); return; }
    runGoals = model.activeGoals(entry);
    if (!runGoals.length) return;
    confirm = openCard({ title: '시나리오 실행', file: 'scenario-run.html', parent: overlay, width: 440, height: 310,
      payload: { name: entry.name, budget: RUN_BUDGET, optimized: runGoals.some((goal) => goal.gatherModes),
        enabled: runGoals.length, total: entry.goals.length },
      closed: () => { confirm = null; runGoals = null; } });
  }

  function openGoal(input) {
    if (goal) { goal.focus(); return; }
    const index = input?.index;
    if (index !== null && (!Number.isInteger(index) || index < 0)) return;
    let existing = null;
    if (index !== null) {
      try { existing = model.goal(input.goal); } catch { return; }
    }
    goalIndex = index;
    // the goals that run before (a 양산 goal's estimate leaves their materials - user 12-10)
    const before = (Array.isArray(input?.before) ? input.before : []).flatMap((g) => { try { return [model.goal(g)]; } catch { return []; } });
    const goalType = existing?.type ?? ([model.COUNT, model.MASS].includes(input?.type) ? input.type : model.STOCK);
    goal = openCard({ title: '목표 설정', file: 'scenario-goal.html', parent: editor, width: 440, height: goalType === model.MASS ? 470 : 426,
      payload: { items: model.ITEMS, goal: existing, goalType, before,
        catalog: { ...catalog(), prefer: preferred() } }, closed: () => { goal = null; if (picker) picker.close(); } });
  }

  // 아이템 선택 (user 12-07): a card over the goal card, as the goal card over the settings
  function openPicker(input) {
    if (picker) { picker.focus(); return; }
    // 아이템 양산 picks as 횟수 수행 does: equipment too (user 12-10)
    const mode = [model.COUNT, model.MASS].includes(input?.mode) ? 'count' : 'stockpile';
    const selected = typeof input?.selected === 'string' ? input.selected : null;
    const { items, grades } = catalog();
    picker = openCard({ title: '아이템 선택', file: 'item-picker.html', parent: goal, width: 500, height: 520,
      payload: { items, grades, mode, selected }, closed: () => { picker = null; } });
  }

  ipcMain.on('scenario-settings', (event, action, input) => {
    if (confirm && event.sender === confirm.webContents) {
      if (action === 'cancel') confirm.close();
      if (action === 'run' && Number.isSafeInteger(input) && input >= 0 && input <= RUN_BUDGET.max && input % RUN_BUDGET.step === 0) {
        const goals = runGoals;
        confirm.close();
        start(goals, input);
      }
      return;
    }
    if (picker && event.sender === picker.webContents) {
      if (action === 'cancel') picker.close();
      if (action === 'pick-item' && typeof input?.name === 'string' && catalog().items.some((row) => row[0] === input.name)) {
        send(goal, 'scenario-picked', { name: input.name });
        picker.close();
      }
      return;
    }
    if (goal && event.sender === goal.webContents) {
      if (picker) return;
      if (action === 'cancel') goal.close();
      if (action === 'open-picker') openPicker(input);
      if (action === 'estimate' && Number.isSafeInteger(input?.key)) {
        const window = goal;
        const answer = (data) => { if (!window.isDestroyed()) send(window, 'scenario-estimate', { key: input.key, ...data }); };
        let value;
        try {
          value = model.goal(input.goal);
          if (value.type !== model.MASS || !estimate) throw new Error('예상을 셀 수 없습니다.');
        } catch (error) { answer({ error: error.message }); return; }
        const before = (Array.isArray(input.before) ? input.before : []).flatMap((g) => { try { return [model.goal(g)]; } catch { return []; } });
        estimate(value, before).then((result) => answer({ result }), (error) => answer({ error: error.message }));
      }
      if (action === 'save-goal') {
        try {
          const value = model.goal(input.goal);
          send(editor, 'scenario-goal', { index: goalIndex, goal: value });
          goal.close();
        } catch (error) { send(goal, 'scenario-error', { message: error.message }); }
      }
      return;
    }
    if (!editor || event.sender !== editor.webContents || goal) return;
    if (action === 'cancel') editor.close();
    if (action === 'open-goal') openGoal(input);
    if (action === 'save') {
      try { save(model.validate(input)); editor.close(); }
      catch (error) { send(editor, 'scenario-error', { message: error.message }); }
    }
  });

  const windows = () => [editor, goal, picker, confirm].filter((window) => window?.isVisible());
  return { open, openRun, isOpen: () => windows().length > 0, window: () => editor, goalWindow: () => goal, pickerWindow: () => picker, place() {
    for (const window of windows()) layouts.get(window)();
  }, keepTop() {
    for (const window of windows()) window.moveTop();
  } };
}

module.exports = { create };
