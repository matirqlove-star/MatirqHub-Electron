const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('matirq', {
  // window controls
  minimize: () => ipcRenderer.send('app:minimize'),
  maximize: () => ipcRenderer.send('app:maximize'),
  close: () => ipcRenderer.send('app:close'),

  // dialogs / shell
  pickFolder: () => ipcRenderer.invoke('dialog:pick-folder'),
  pickFile: () => ipcRenderer.invoke('dialog:pick-file'),
  saveFile: (opts) => ipcRenderer.invoke('dialog:save-file', opts),
  pickJson: () => ipcRenderer.invoke('dialog:pick-json'),
  readTextFile: (p) => ipcRenderer.invoke('fs:read-text-file', p),
  writeTextFile: (p, data) => ipcRenderer.invoke('fs:write-text-file', p, data),
  saveClipboardImage: (payload) => ipcRenderer.invoke('clipboard:save-image', payload),
  openPath: (p) => ipcRenderer.invoke('shell:open-path', p),

  // persistence
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (s) => ipcRenderer.invoke('settings:set', s),

  // opencode
  opencodeStatus: () => ipcRenderer.invoke('opencode:status'),
  opencodeModels: () => ipcRenderer.invoke('opencode:models'),
  opencodeInstall: () => ipcRenderer.invoke('opencode:install'),

  // chat (streaming)
  chat: (payload) => ipcRenderer.invoke('chat:run', payload),
  chatStop: () => ipcRenderer.invoke('chat:stop'),
  onChatChunk: (cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on('chat:chunk', fn);
    return () => ipcRenderer.removeListener('chat:chunk', fn);
  },
  onChatStatus: (cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on('chat:status', fn);
    return () => ipcRenderer.removeListener('chat:status', fn);
  },
  onChatActivity: (cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on('chat:activity', fn);
    return () => ipcRenderer.removeListener('chat:activity', fn);
  },
  onChatEvent: (cb) => { const fn = (_e, data) => cb(data); ipcRenderer.on('chat:event', fn); return () => ipcRenderer.removeListener('chat:event', fn); },
  onChatEventUpdate: (cb) => { const fn = (_e, data) => cb(data); ipcRenderer.on('chat:event:update', fn); return () => ipcRenderer.removeListener('chat:event:update', fn); },
  onChatTools: (cb) => { const fn = (_e, data) => cb(data); ipcRenderer.on('chat:tools', fn); return () => ipcRenderer.removeListener('chat:tools', fn); },
  onChatDone: (cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on('chat:done', fn);
    return () => ipcRenderer.removeListener('chat:done', fn);
  },

  // updates
  updateCheck: (repo) => ipcRenderer.invoke('update:check', repo),
  updateDownload: (info) => ipcRenderer.invoke('update:download', info),
  onUpdateProgress: (cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on('update:progress', fn);
    return () => ipcRenderer.removeListener('update:progress', fn);
  },

  // diagnostics
  diagGetLogs: () => ipcRenderer.invoke('diag:getLogs'),
  diagCapture: () => ipcRenderer.invoke('diag:capture'),
  diagSend: (payload) => ipcRenderer.invoke('diag:send', payload),
  systemStats: () => ipcRenderer.invoke('system:stats'),
  telegramTest: (payload) => ipcRenderer.invoke('telegram:test', payload),
  telegramSend: (payload) => ipcRenderer.invoke('telegram:send', payload),

  // filesystem helpers for game tools
  scanFolder: (p) => ipcRenderer.invoke('fs:scan-folder', p),
  makeProject: (payload) => ipcRenderer.invoke('fs:make-project', payload),
  listProjects: () => ipcRenderer.invoke('fs:list-projects'),
  deleteProject: (id) => ipcRenderer.invoke('fs:delete-project', id),
  makeWorkspace: (payload) => ipcRenderer.invoke('fs:make-workspace', payload),

  // intelligence core: project brain, agents, autonomous mode
  onIntelEvent: (cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on('intel:event', fn);
    return () => ipcRenderer.removeListener('intel:event', fn);
  },
  brainIndex: (payload) => ipcRenderer.invoke('brain:index', payload),
  brainStatus: (payload) => ipcRenderer.invoke('brain:status', payload),
  brainMap: (payload) => ipcRenderer.invoke('brain:map', payload),
  brainFile: (payload) => ipcRenderer.invoke('brain:file', payload),
  brainMemory: (payload) => ipcRenderer.invoke('brain:memory', payload),
  brainSearch: (payload) => ipcRenderer.invoke('brain:search', payload),
  brainImpact: (payload) => ipcRenderer.invoke('brain:impact', payload),
  brainContext: (payload) => ipcRenderer.invoke('brain:context', payload),
  agentsList: () => ipcRenderer.invoke('agents:list'),
  agentsSetModel: (payload) => ipcRenderer.invoke('agents:set-model', payload),
  agentsHistory: (payload) => ipcRenderer.invoke('agents:history', payload),
  agentsMessages: (payload) => ipcRenderer.invoke('agents:messages', payload),
  agentsSend: (payload) => ipcRenderer.invoke('agents:send', payload),
  autoStart: (payload) => ipcRenderer.invoke('auto:start', payload),
  autoStatus: () => ipcRenderer.invoke('auto:status'),
  autoTask: (payload) => ipcRenderer.invoke('auto:task', payload),
  autoPause: () => ipcRenderer.invoke('auto:pause'),
  autoResume: () => ipcRenderer.invoke('auto:resume'),
  autoStop: () => ipcRenderer.invoke('auto:stop'),
  autoSkip: (payload) => ipcRenderer.invoke('auto:skip', payload),
  autoRetry: (payload) => ipcRenderer.invoke('auto:retry', payload),
  autoApprove: (payload) => ipcRenderer.invoke('auto:approve', payload),
  autoCancel: () => ipcRenderer.invoke('auto:cancel'),
  autoRollback: () => ipcRenderer.invoke('auto:rollback'),
  autoReport: () => ipcRenderer.invoke('auto:report')
});
