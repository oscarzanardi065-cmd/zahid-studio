'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('zs', {
  act: (name, arg) => ipcRenderer.invoke('zs:act', name, arg),
  on: (ch, cb) => {
    if (!['screen', 'notice', 'login-wait'].includes(ch)) return;
    ipcRenderer.on(ch, (_e, data) => cb(data));
  },
  pathForFile: f => { try { return webUtils.getPathForFile(f); } catch { return ''; } }
});
