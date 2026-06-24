'use strict'

const { contextBridge, ipcRenderer } = require('electron')

// 仅暴露白名单内的 IPC 通道给渲染进程，保持 contextIsolation 安全模型
contextBridge.exposeInMainWorld('api', {
  env: {
    list: () => ipcRenderer.invoke('env:list'),
    set: (args) => ipcRenderer.invoke('env:set', args),
    delete: (args) => ipcRenderer.invoke('env:delete', args),
  },
  runtime: {
    list: () => ipcRenderer.invoke('runtime:list'),
    packages: (args) => ipcRenderer.invoke('runtime:packages', args),
    createVenv: (args) => ipcRenderer.invoke('runtime:createVenv', args),
    deleteVenv: (args) => ipcRenderer.invoke('runtime:deleteVenv', args),
    uninstallPackage: (args) => ipcRenderer.invoke('runtime:uninstallPackage', args),
  },
  sw: {
    brew: () => ipcRenderer.invoke('sw:brew'),
    service: (args) => ipcRenderer.invoke('sw:service', args),
    uninstall: (args) => ipcRenderer.invoke('sw:uninstall', args),
    processes: () => ipcRenderer.invoke('sw:processes'),
    kill: (args) => ipcRenderer.invoke('sw:kill', args),
  },
  ai: {
    getConfig: () => ipcRenderer.invoke('ai:getConfig'),
    saveConfig: (args) => ipcRenderer.invoke('ai:saveConfig', args),
    userInfo: () => ipcRenderer.invoke('ai:userInfo'),
    models: (type) => ipcRenderer.invoke('ai:models', type),
    chat: (args) => ipcRenderer.invoke('ai:chat', args),
  },
  pickDir: () => ipcRenderer.invoke('dialog:pickDir'),
})
