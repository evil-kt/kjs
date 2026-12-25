// Optional document provider. Keep Volar objects and their coordinate system
// local to this adapter. Nothing from a virtual .vue.ts is directly editable.
import { createRequire } from "node:module"
const require = createRequire(import.meta.url)

export function vueDocuments(ts, options) {
  const vue = require("@vue/language-core")
  const {SourceMap,isReferencesEnabled,isRenameEnabled} = require("@volar/language-core")
  const plugin = vue.createVueLanguagePlugin(ts,options,vue.getDefaultCompilerOptions(),id=>id)
  const roots = new Map()
  return {
    project(path, text) {
      const snapshot = ts.ScriptSnapshot.fromString(text)
      const old = roots.get(path)
      const root = old ? plugin.updateVirtualCode(path,old,snapshot) :
        plugin.createVirtualCode(path,"vue",snapshot)
      if (!root) throw Error("Cannot project "+path)
      roots.set(path,root)
      const service = plugin.typescript.getServiceScript(root)
      if (!service) throw Error("No Vue service script for "+path)
      const {code,extension} = service
      const mapper = new SourceMap(code.mappings)
      return {
        id:path+extension, snapshot:code.snapshot,
        range(start,end) {
          for (const [left,right,from,to] of mapper.toSourceRange(start,end,false,isReferencesEnabled)) {
            if (text.slice(left,right)!==code.snapshot.getText(start,end)) continue
            return {start:left,end:right,editable:isRenameEnabled(from.data) && isRenameEnabled(to.data)}
          }
        }
      }
    },
    dispose() {
      for (const [file,root] of roots) plugin.disposeVirtualCode(file,root)
      roots.clear()
    }
  }
}
