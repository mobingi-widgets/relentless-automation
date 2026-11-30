// The drag catcher's ears (dock.js, user 2026-12-01: a release over the game - run as administrator - never reached
// the overlay, so the drag went on). The catcher is a nearly see-through window over the screen, made only while
// something is dragged: whatever the pointer is over, the release lands here. A press here (a second click) drops too;
// Esc cancels. Same file in every overlay (src/shared).
const { ipcRenderer } = require('electron');

const say = (kind) => ipcRenderer.send('dock-catcher', kind);
window.addEventListener('pointerup', () => say('up'), true);
window.addEventListener('mouseup', () => say('up'), true);
window.addEventListener('pointerdown', () => say('down'), true);
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); say('esc'); } }, true);
