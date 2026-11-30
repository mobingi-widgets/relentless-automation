'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('widget', {
  ui: (action, value) => ipcRenderer.send('ui', action, value),
  scenario: (action, value) => ipcRenderer.send('scenario-settings', action, value),
  onFeed: (receive) => ipcRenderer.on('widget-state', (_event, value) => receive(value)),
});
