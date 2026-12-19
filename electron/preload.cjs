const { contextBridge, ipcRenderer } = require('electron');

// Fetched synchronously so it can be exposed as a plain string: the renderer
// needs it on its very first request, and sendSync works under sandbox: true
// where process.env does not reliably carry main-process values.
const apiToken = ipcRenderer.sendSync('app:get-api-token');

contextBridge.exposeInMainWorld('studyOS', {
  // Proves to the local backend that a request came from this app's renderer
  // rather than from a web page that merely knows the port number.
  apiToken,

  setAnthropicKey: (key) => ipcRenderer.invoke('secrets:set-anthropic-key', key),
  clearAnthropicKey: () => ipcRenderer.invoke('secrets:clear-anthropic-key'),
  getAnthropicKeyStatus: () => ipcRenderer.invoke('secrets:get-anthropic-key-status'),

  setOpenAIKey: (key) => ipcRenderer.invoke('secrets:set-openai-key', key),
  clearOpenAIKey: () => ipcRenderer.invoke('secrets:clear-openai-key'),
  getOpenAIKeyStatus: () => ipcRenderer.invoke('secrets:get-openai-key-status'),

  setCanvasToken: (key) => ipcRenderer.invoke('secrets:set-canvas-key', key),
  clearCanvasToken: () => ipcRenderer.invoke('secrets:clear-canvas-key'),
  getCanvasTokenStatus: () => ipcRenderer.invoke('secrets:get-canvas-key-status'),

  // Course-site logins (HTTP Basic) for assignment sources behind a password.
  // Write-only by design: the renderer can store, clear, and list *which*
  // sources have a login, but can never read a stored password back.
  setSourceLogin: (id, username, password) => ipcRenderer.invoke('secrets:set-source-login', id, username, password),
  clearSourceLogin: (id) => ipcRenderer.invoke('secrets:clear-source-login', id),
  listSourceLogins: () => ipcRenderer.invoke('secrets:list-source-logins'),

  saveBackup: (jsonString) => ipcRenderer.invoke('backup:save', jsonString),
});
