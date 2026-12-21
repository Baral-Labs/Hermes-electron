import { contextBridge, ipcRenderer } from 'electron'

// Basic Auth prompt → main process. The main side only accepts messages from the prompt it opened.
contextBridge.exposeInMainWorld('authPrompt', {
  submit: (result: { u: string; p: string; r: boolean } | null) => ipcRenderer.send('auth:result', result)
})
