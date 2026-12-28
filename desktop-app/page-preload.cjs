// Runs in every page and frame of the Browser panel before its own scripts. browser.cjs uses it as well, because this file
// comes too late for a bare frame, and what browser.cjs does can't reach a frame of another website.
const { contextBridge } = require('electron')

/** Takes away what would open a window of the system over the app. */
function without() {
  const { apply } = Reflect,
    { toLowerCase } = String.prototype,
    { execCommand } = Document.prototype
  window.print = () => {}
  Document.prototype.execCommand = function (what, ui, value) {
    const name = `${what}`
    return apply(toLowerCase, name, []) !== 'print' && apply(execCommand, this, [name, ui, value])
  }
  delete window.showSaveFilePicker
  delete window.showDirectoryPicker
}
if (contextBridge) contextBridge.executeInMainWorld({ func: without })
else module.exports = without
