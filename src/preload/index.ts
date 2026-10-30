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
  listPlatforms: () => ipcRenderer.invoke('forge:list-platforms'),
  getPublishKits: (dir: string) => ipcRenderer.invoke('forge:get-publish', dir),
  generatePublishKit: (dir: string, platformId: string) => ipcRenderer.invoke('forge:generate-publish', dir, platformId),
  savePublishKit: (dir: string, kit: unknown) => ipcRenderer.invoke('forge:save-publish', dir, kit),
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
