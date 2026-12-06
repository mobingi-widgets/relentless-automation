const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cli', {
  onModel: (fn) => ipcRenderer.on('clicard', (_e, m) => fn(m)),
  act: (action, arg) => ipcRenderer.send('clicard', action, arg),
});
