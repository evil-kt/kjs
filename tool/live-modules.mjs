import { createHash } from "node:crypto"
import { posix, dirname, relative, join } from "node:path"
import { globSync, readFileSync, statSync } from "node:fs"

const prefix = "\0kjs-live:"
const idFor = path => prefix + path
const canonical = path => path.replaceAll("\\","/")

// 冷启动读取整个 ESM 图一次，后续只替换编译器确认变更的模块。所有路径均来自已校验的编译输出。
export function liveModules() {
  let files = new Map(), entry
  function apply(stats) {
    const dir = dirname(stats.entry)
    // 编译器的 emitted 只表示首个路径，outputs 才包含本轮重新链接的所有模块。
    const outputs = stats.outputs ?? stats.emitted
    const full = !files.size || stats.mode === "cold" || stats.resync || stats.deleted?.length > 0 || outputs == null
    const changed = full ? globSync("**/*.mjs", {cwd:dir}) : typeof outputs === "string" ? [outputs] : outputs
    const next = full ? new Map() : new Map(files)
    const dirty = []
    for(const file of changed){
      const path=canonical(file)
      if (!path.endsWith(".mjs")) continue
      if(!/^[^:\0]+$/.test(path) || path.startsWith("/") || path.split("/").some(v=>["",".",".."].includes(v))) throw Error("无效的 JS 输出路径")
      const code=readFileSync(join(dir,path),"utf8")
      if(code!==files.get(path))dirty.push(idFor(path))
      next.set(path,code)
    }
    const name=canonical(relative(dir,stats.entry))
    if(!next.has(name))throw Error("缺少开发入口")
    if(full) for(const path of files.keys()) if(!next.has(path))dirty.push(idFor(path))
    entry=name
    files=next
    return dirty
  }
  return {
    apply,
    serialize:()=>JSON.stringify([entry,Array.from(files)]),
    restore(data) {
      const [name,list]=JSON.parse(data)
      const next=new Map(list)
      if(!next.has(name))throw Error("开发快照缺少入口")
      files=next
      entry=name
    },
    get size(){return files.size},
    get entry(){return idFor(entry)},
    resolve(id,importer) {
      if(id.startsWith(prefix))return files.has(id.slice(prefix.length)) ? id : undefined
      if(!importer?.startsWith(prefix) || !id.startsWith("."))return
      const path=posix.join(posix.dirname(importer.slice(prefix.length)),id)
      if(!files.has(path))throw Error("缺少 Kotlin 模块 "+path)
      return idFor(path)
    },
    load(id) {if(id.startsWith(prefix))return files.get(id.slice(prefix.length))},
    invalidate(graph,dirty,stamp) {
      const seen=new Set()
      function visit(mod) {
        if(!mod || seen.has(mod) || !mod.id?.startsWith(prefix))return
        seen.add(mod)
        for(const importer of mod.importers)visit(importer)
      }
      for(const id of dirty)visit(graph.getModuleById(id))
      const invalidated=new Set()
      for(const mod of seen)graph.invalidateModule(mod,invalidated,stamp,true)
      return seen.size
    },
  }
}

// 每个会话只缓存本进程实际读过的源码摘要，新增、删除和回滚均检查。
export function sourceTracker(roots) {
  let last=new Map()
  return function scan({ verify = true } = {}) {
    const hash=createHash("sha256"), current=new Map(), changed=[]
    for(const {dir} of roots)for(const rel of globSync("**/*.kt",{cwd:dir}).sort()){
      const file=join(dir,rel)
      const {dev,ino,size,mtimeNs,ctimeNs}=statSync(file,{bigint:true})
      const stamp=[dev,ino,size,mtimeNs,ctimeNs].join("/")
      const prior=last.get(file)
      // Windows 上同一时钟刻度内的等长写入不会改变文件标识或时间戳。
      const digest=!verify && process.platform!=="win32" && prior?.stamp===stamp ? prior.digest :
        createHash("sha256").update(readFileSync(file)).digest("hex")
      current.set(file,{digest,stamp})
      hash.update(file).update("\0").update(digest)
      if(prior?.digest!==digest)changed.push(file)
    }
    for(const path of last.keys())if(!current.has(path))changed.push(path)
    last=current
    return {key:hash.digest("hex"),changed}
  }
}
