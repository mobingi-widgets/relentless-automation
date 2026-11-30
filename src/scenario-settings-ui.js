'use strict';

const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');
const cardwin = require('./shared/cardwin');
const model = require('./scenario-model');
const RUN_BUDGET = { initial: 1000, max: 10000, step: 5 };

function create({ overlay, gameRect, webPreferences, scale, read, save, start }) {
  let editor, goal, confirm, goalIndex, runGoals;
  const send = (win, type, payload) => win?.webContents.send('widget-state', { type, ...payload });
  const layouts = new WeakMap();

  function openCard({ title, file, parent, width, height, payload, closed }) {
    const { l, r, t, b } = cardwin.MARGIN;
    const layout = () => {
      const anchor = parent === overlay ? gameRect() : cardwin.toCard(parent.getBounds(), parent.webContents.getZoomFactor());
      const area = (anchor ? screen.getDisplayMatching(anchor) : screen.getPrimaryDisplay()).workArea;
      const center = anchor ?? area;
      const zoom = Math.min(scale(), area.width / (width + l + r), area.height / (height + t + b));
      const card = { width: Math.round(width * zoom), height: Math.round(height * zoom) };
      card.x = Math.max(area.x + l * zoom, Math.min(center.x + (center.width - card.width) / 2,
        area.x + area.width - r * zoom - card.width));
      card.y = Math.max(area.y + t * zoom, Math.min(center.y + (center.height - card.height) / 2,
        area.y + area.height - b * zoom - card.height));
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
      width: 590, height: 540, payload: { state: read(), items: model.ITEMS }, closed: () => { editor = null; } });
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
    goal = openCard({ title: '목표 설정', file: 'scenario-goal.html', parent: editor, width: 440, height: 426,
      payload: { items: model.ITEMS, goal: existing }, closed: () => { goal = null; } });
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
    if (goal && event.sender === goal.webContents) {
      if (action === 'cancel') goal.close();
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

  const windows = () => [editor, goal, confirm].filter((window) => window?.isVisible());
  return { open, openRun, isOpen: () => windows().length > 0, window: () => editor, goalWindow: () => goal, place() {
    for (const window of windows()) layouts.get(window)();
  }, keepTop() {
    for (const window of windows()) window.moveTop();
  } };
}

module.exports = { create };
