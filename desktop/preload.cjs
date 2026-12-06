const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("rp", {
  getData: () => ipcRenderer.invoke("data:get"),
  saveSettings: value => ipcRenderer.invoke("settings:save", value),
  addKnowledge: value => ipcRenderer.invoke("knowledge:add", value),
  deleteKnowledge: id => ipcRenderer.invoke("knowledge:delete", id),
  importForumUrl: url => ipcRenderer.invoke("knowledge:import-url", url),
  transcribe: payload => ipcRenderer.invoke("ai:transcribe", payload),
  checkOllama: settings => ipcRenderer.invoke("ollama:check", settings),
  checkGemini: settings => ipcRenderer.invoke("gemini:check", settings),
  setupWhisper: () => ipcRenderer.invoke("whisper:setup"),
  onWhisperStatus: callback => ipcRenderer.on("whisper:status", (_event, message) => callback(message)),
  answer: question => ipcRenderer.invoke("ai:answer", question),
  alwaysOnTop: value => ipcRenderer.invoke("window:always-on-top", value),
  version: () => ipcRenderer.invoke("app:version")
});
