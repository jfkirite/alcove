// Lets the interface tell the window where the Browser panel is and which of its buttons was pressed. Nothing else.
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('alcoveBrowser', {
  tell: what => ipcRenderer.send('browser', what),
  listen: hear => {
    const on = (_e, news) => hear(news)
    ipcRenderer.on('browser', on)
    return () => ipcRenderer.off('browser', on)
  },
})
