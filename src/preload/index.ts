// 预加载：向页面暴露最小、可控的 API（contextBridge）
import { contextBridge, ipcRenderer } from 'electron';

const API = {
  getSettings: () => ipcRenderer.invoke('forge:get-settings'),
  saveSettings: (s: unknown) => ipcRenderer.invoke('forge:save-settings', s),
  testArk: () => ipcRenderer.invoke('forge:test-ark'),
  testSpeech: () => ipcRenderer.invoke('forge:test-speech'),
  listTemplates: () => ipcRenderer.invoke('forge:list-templates'),
  listVoices: () => ipcRenderer.invoke('forge:list-voices'),
  listImageModels: () => ipcRenderer.invoke('forge:list-image-models'),
  suggestTopics: (templateId: string, keyword: string) => ipcRenderer.invoke('forge:suggest-topics', templateId, keyword),
  chatNewSession: () => ipcRenderer.invoke('forge:chat-new'),
  chatListSessions: () => ipcRenderer.invoke('forge:chat-sessions'),
  chatDeleteSession: (id: string) => ipcRenderer.invoke('forge:chat-delete', id),
  chatSend: (sessionId: string, text: string) => ipcRenderer.invoke('forge:chat-send', sessionId, text),
  chatStop: () => ipcRenderer.send('forge:chat-cancel'),
  onChatDelta: (cb: (e: unknown) => void) => {
    const fn = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('forge:chat-delta', fn);
    return () => ipcRenderer.removeListener('forge:chat-delta', fn);
  },
  pubListAccounts: () => ipcRenderer.invoke('forge:pub-list-accounts'),
  pubAddAccount: () => ipcRenderer.invoke('forge:pub-add-account'),
  pubCheckAccount: (id: string) => ipcRenderer.invoke('forge:pub-check-account', id),
  pubRenameAccount: (id: string, name: string) => ipcRenderer.invoke('forge:pub-rename-account', id, name),
  pubRemoveAccount: (id: string) => ipcRenderer.invoke('forge:pub-remove-account', id),
  pubListTasks: () => ipcRenderer.invoke('forge:pub-list-tasks'),
  pubCreateTask: (input: unknown) => ipcRenderer.invoke('forge:pub-create-task', input),
  pubCreateSeries: (input: unknown) => ipcRenderer.invoke('forge:pub-create-series', input),
  pubUpdateTask: (id: string, patch: unknown) => ipcRenderer.invoke('forge:pub-update-task', id, patch),
  pubCancelTask: (id: string) => ipcRenderer.invoke('forge:pub-cancel-task', id),
  pubRetryTask: (id: string) => ipcRenderer.invoke('forge:pub-retry-task', id),
  pubRunNow: (id: string) => ipcRenderer.invoke('forge:pub-run-now', id),
  pubTaskLogsDir: (id: string) => ipcRenderer.invoke('forge:pub-task-logs', id),
  onPubEvent: (cb: (e: unknown) => void) => {
    const fn = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('forge:pub-event', fn);
    return () => ipcRenderer.removeListener('forge:pub-event', fn);
  },
  listPlatforms: () => ipcRenderer.invoke('forge:list-platforms'),
  getPublishKits: (dir: string) => ipcRenderer.invoke('forge:get-publish', dir),
  generatePublishKit: (dir: string, platformId: string) => ipcRenderer.invoke('forge:generate-publish', dir, platformId),
  savePublishKit: (dir: string, kit: unknown) => ipcRenderer.invoke('forge:save-publish', dir, kit),
  listCoverTemplates: () => ipcRenderer.invoke('forge:list-cover-templates'),
  getCoverSpec: (dir: string) => ipcRenderer.invoke('forge:get-cover-spec', dir),
  saveCoverSpec: (dir: string, spec: unknown) => ipcRenderer.invoke('forge:save-cover-spec', dir, spec),
  suggestCoverTitles: (dir: string) => ipcRenderer.invoke('forge:suggest-cover-titles', dir),
  generateCover: (dir: string, spec: unknown, imageModelId: string) =>
    ipcRenderer.invoke('forge:generate-cover', dir, spec, imageModelId),
  copyText: (text: string) => ipcRenderer.send('forge:copy-text', text),
  listProjects: () => ipcRenderer.invoke('forge:list-projects'),
  deleteProject: (dir: string) => ipcRenderer.invoke('forge:delete-project', dir),
  env: () => ipcRenderer.invoke('forge:env'),
  runProject: (cfg: unknown) => ipcRenderer.invoke('forge:run', cfg),
  cancelProject: () => ipcRenderer.send('forge:cancel'),
  reveal: (p: string) => ipcRenderer.send('forge:reveal', p),
  openExternal: (url: string) => ipcRenderer.send('forge:open-external', url),
  onProgress: (cb: (e: unknown) => void) => {
    const fn = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('forge:progress', fn);
    return () => ipcRenderer.removeListener('forge:progress', fn);
  },
};

const WORKER = {
  ready: () => ipcRenderer.send('forge:worker-ready'),
  onJob: (cb: (job: unknown) => void) => {
    ipcRenderer.on('forge:render-job', (_e, job) => cb(job));
  },
  progress: (jobId: string, pct: number, message: string) =>
    ipcRenderer.send('forge:render-progress', { jobId, pct, message }),
  result: (jobId: string, error: string | null, mp4?: ArrayBuffer) =>
    ipcRenderer.send('forge:render-result', { jobId, error, mp4 }),
};

contextBridge.exposeInMainWorld('forge', API);
contextBridge.exposeInMainWorld('forgeWorker', WORKER);

// 线上授权（卡密激活）
contextBridge.exposeInMainWorld('reelbook', {
  getAuthStatus: () => ipcRenderer.invoke('auth:status'),
  login: (cdk: string) => ipcRenderer.invoke('auth:login', cdk),
  heartbeat: () => ipcRenderer.invoke('auth:heartbeat'),
  logout: () => ipcRenderer.invoke('auth:logout'),
  expireSession: () => ipcRenderer.invoke('auth:expire'),
});
