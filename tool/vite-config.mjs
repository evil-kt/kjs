import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { basename, join } from "node:path"
import { pathToFileURL } from "node:url"
import { normalizePath } from "vite"
import { compile } from "./index.mjs"
import { environmentsAt, matches, sources } from "./project.mjs"
import { viteDiagnostic } from "./diagnostics.mjs"

// Vite keeps the original inline config for restarts. Replace it only after
// the next Kotlin config and its transitive sidecars have loaded successfully.
export function kotlinConfig(root,cmd,force) {
  const file=join(root,"vite.config.kt")
  let owner, inputs=new Set(), pending=Promise.resolve()
  const controller={restarting:false,owns:path=>inputs.has(path) || path.endsWith(".kt") && [owner,...owner.dependencies].some(p=>matches(p,path))}
  async function load() {
    const candidates=environmentsAt(root).filter(p=>matches(p,file))
    if (candidates.length!==1) throw Error("Include vite.config.kt in exactly one Kotlin environment")
    owner=candidates[0]
    const next=new Set()
    for (const p of [...owner.dependencies,owner]) {
      const {kotlin,scripts}=sources(p,{allowEmpty:true})
      for (const path of [...kotlin,...scripts]) next.add(normalizePath(path))
    }
    const result=await compile(root,{env:owner.name,force,watchInputs:true,checkOnly:true})
    if (!result.js) throw Error("vite.config.kt requires JS output")
    for (const path of result.typeInputs ?? []) {
      if (/\.(?:[cm]?[jt]sx?|vue)$/.test(path)) next.add(normalizePath(path))
    }
    inputs=next
    // A query on the entry alone leaves its static ESM imports cached by Node.
    const dir=mkdtempSync(join(owner.cache,"vite-config-"))
    try {
      cpSync(owner.output,dir,{recursive:true})
      const module=await import(pathToFileURL(join(dir,basename(result.js))).href)
      const config=module.config ?? module.default
      if (!config) throw Error("Define a public config() or config in vite.config.kt")
      return typeof config==="function" ? await config({command:cmd==="build"?"build":"serve",
        mode:cmd==="dev"?"development":"production"}) : config
    } finally { rmSync(dir,{recursive:true,force:true}) }
  }
  function plugin(inline) {
    return {
      name:"kjs:vite-config", enforce:"pre",
      configureServer(server) { server.watcher.add([...inputs]) },
      async hotUpdate({file:path,server}) {
        if (this.environment.name!=="client") return
        if (!controller.owns(path)) return
        pending=pending.then(async()=>{
          try {
            const next=inline(await load())
            controller.restarting=true
            console.log("[kjs] Reloading vite.config.kt")
            server.config.inlineConfig=next
            await server.restart()
          } catch(error) {
            const err=viteDiagnostic(owner,error)
            server.config.logger.error("[kjs] "+error.message)
            server.ws.send({type:"error",err})
          } finally { controller.restarting=false }
        })
        await pending
        return []
      }
    }
  }
  return {controller,load,plugin}
}
