// The 앱 로그 card's page (applog.html) <-> applog-ui.js
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('applog', {
  onModel: (fn) => ipcRenderer.on('applog', (_e, m) => fn(m)),
  act: (action, arg) => ipcRenderer.send('applog-ui', action, arg),
});
