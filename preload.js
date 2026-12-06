const { contextBridge, ipcRenderer, webUtils } = require('electron');
const inv = (channel) => (payload) => ipcRenderer.invoke(channel, payload);

contextBridge.exposeInMainWorld('matirq', {
  // window controls
  onAppEvent: (cb) => {
    const fn = (_e, evt) => cb(evt);
    ipcRenderer.on('app:performance-mode', () => cb('performance-mode'));
    return () => ipcRenderer.removeListener('app:performance-mode', fn);
  },
  minimize: () => ipcRenderer.send('app:minimize'),
  maximize: () => ipcRenderer.send('app:maximize'),
  close: () => ipcRenderer.send('app:close'),

  // dialogs / shell
  pickFolder: () => ipcRenderer.invoke('dialog:pick-folder'),
  pickFile: () => ipcRenderer.invoke('dialog:pick-file'),
  pickAnyFile: () => ipcRenderer.invoke('dialog:pick-any-file'),
  saveFile: (opts) => ipcRenderer.invoke('dialog:save-file', opts),
  pickJson: () => ipcRenderer.invoke('dialog:pick-json'),
  fsExists: (payload) => ipcRenderer.invoke('fs:exists', payload),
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
  autoReport: () => ipcRenderer.invoke('auto:report'),

  // game studio: optimization, modding, binary lab, porting, migration
  studioScan: inv('studio:scan'), studioLastScan: inv('studio:last-scan'),
  studioProfiles: inv('studio:profiles'), studioHardware: inv('studio:hardware'),
  studioOptimize: inv('studio:optimize'), studioBenchmark: inv('studio:benchmark'),
  modList: inv('mod:list'), modGet: inv('mod:get'), modCreate: inv('mod:create'),
  modUpdate: inv('mod:update'), modAddFiles: inv('mod:add-files'), modImport: inv('mod:import'),
  modExport: inv('mod:export'), modBackup: inv('mod:backup'), modCompare: inv('mod:compare'),
  modDelete: inv('mod:delete'), modToggle: inv('mod:toggle'), modCompat: inv('mod:compat'),
  modOrder: inv('mod:order'), modAi: inv('mod:ai'),
  binAnalyze: inv('bin:analyze'), binGhidraStatus: inv('bin:ghidra-status'),
  binGhidraRun: inv('bin:ghidra-run'), binDiff: inv('bin:diff'),
  portAnalyze: inv('port:analyze'), portTools: inv('port:tools'),
  portAndroidProfile: inv('port:android-profile'), portBuild: inv('port:build'),
  portApkInfo: inv('port:apk-info'), portInstall: inv('port:install'),
  migrateAnalyze: inv('migrate:analyze'), migratePlan: inv('migrate:plan'), migrateAssets: inv('migrate:assets'),

  // unified AI workstation
  getFilePath: (file) => webUtils.getPathForFile(file),
  wsTools: inv('ws:tools'), wsAsk: inv('ws:ask'), wsStatus: inv('ws:status'),
  wsTask: inv('ws:task'), wsHistory: inv('ws:history'), wsPause: inv('ws:pause'),
  wsResume: inv('ws:resume'), wsStop: inv('ws:stop'), wsCancel: inv('ws:cancel'),
  wsApprove: inv('ws:approve'), wsRetry: inv('ws:retry'), wsSkip: inv('ws:skip'),
  wsFollowup: inv('ws:followup'), wsAttachRead: inv('ws:attach-read'),
  wsSaveResult: inv('ws:save-result'), wsExportReport: inv('ws:export-report'),
  wsPerfReport: inv('ws:perf-report'), wsPerfRecord: inv('ws:perf-record'),
  wsTimeList: inv('ws:time-list'), wsTimeCompare: inv('ws:time-compare'),
  wsTimeCheckpoint: inv('ws:time-checkpoint'), wsTimeRestore: inv('ws:time-restore'),
  wsModelPlan: inv('ws:model-plan'), wsQa: inv('ws:qa'), wsBuildProject: inv('ws:build-project'),
  brainDecisions: inv('brain:decisions'), brainDecisionAdd: inv('brain:decision-add'),
  brainAnalysisCache: inv('brain:analysis-cache'), brainFresh: inv('brain:fresh'), brainChanges: inv('brain:changes')
});
