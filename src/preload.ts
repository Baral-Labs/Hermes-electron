import { contextBridge, ipcRenderer } from 'electron'
import type { ShellAPI, ShellSnapshot } from './types'

const api: ShellAPI = {
  onState: callback => ipcRenderer.on('shell:state', (_event, state: ShellSnapshot) => callback(state)),
  action: (action, payload) => ipcRenderer.send('shell:action', action, payload),
  savePreferences: value => ipcRenderer.invoke('shell:preferences', value)
}
contextBridge.exposeInMainWorld('mira', api)
