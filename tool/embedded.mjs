import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { extname, relative, sep } from "node:path"
import { globSync } from "tinyglobby"
import picomatch from "picomatch"

// Host documents are read only in the trusted editor process. The adapter
// supplies ordered UTF-16 spans; it never selects a file for the IDE to open.
export function embeddedProjection(provider, file, text) {
  const result = provider.project({file,text})
  if (result == null) return
  const {regions, imports = [], analysisStart = 0, prefix = "", suffix = ""} = result
  if (!Array.isArray(imports) || imports.some(s=>typeof s !== "string" || !/^import[ \t]+[^;\r\n]+$/u.test(s)) ||
      !Array.isArray(regions) || !regions.length) throw Error("Invalid embedded Kotlin document: "+file)
  if (typeof prefix !== "string" || typeof suffix !== "string" || !Number.isSafeInteger(analysisStart) || analysisStart < 0 || analysisStart >= regions.length)
    throw Error("Invalid embedded Kotlin analysis start: "+file)
  let last = 0
  const parts = regions.map(({start,end,prefix="",suffix="",replaceSyntax=false})=>{
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < last ||
        end <= start || end > text.length || typeof prefix !== "string" ||
        typeof suffix !== "string" || typeof replaceSyntax !== "boolean")
      throw Error("Invalid or overlapping embedded Kotlin ranges: "+file)
    last = end
    return {start,end,prefix,suffix,replaceSyntax}
  })
  return {regions:parts,imports,analysisStart,prefix,suffix}
}

export function embeddedSources(project, plugins) {
  const extensions = new Map()
  for (const {name,embeddedKotlin:provider} of plugins) {
    if (!provider) continue
    if (provider.version!==1 || typeof provider.project!=="function" ||
        !Array.isArray(provider.extensions) || !provider.extensions.length)
      throw Error("Invalid embeddedKotlin provider: "+name)
    for (const ext of provider.extensions) {
      if (typeof ext!=="string" || !/^\.[a-zA-Z0-9_-]+$/.test(ext) || ext===".kt" || extensions.has(ext))
        throw Error("Invalid or duplicate embedded extension "+ext+" from "+name)
      extensions.set(ext,provider)
    }
  }
  if (!extensions.size) return
  const owned = new Map(), documents = []
  const excluded = picomatch(project.exclude ?? [],{dot:true})
  for (const root of project.roots) {
    const patterns = [...extensions.keys()].map(ext=>"**/*"+ext)
    const paths = globSync(patterns, {cwd:root,absolute:true,followSymbolicLinks:false,
      ignore:["**/node_modules/**","**/.git/**","**/.kjs*/**","**/dist/**"]})
    for (const file of paths.sort()) {
      const relativeName = relative(project.root,file).split(sep).join("/")
      if (owned.has(file) || excluded(relativeName)) continue
      const provider=extensions.get(extname(file))
      const source=readFileSync(file,"utf8").replace(/\r\n?/g,"\n")
      // A partial save in one host file must not break the entire project.
      let view
      try { view=embeddedProjection(provider,file,source) }
      catch (error) {
        console.warn("[kjs] Cannot project "+relativeName+": "+error.message)
        continue
      }
      if (!view) continue
      const id=createHash("sha256").update(relativeName).digest("hex").slice(0,20)
      owned.set(file,provider)
      documents.push({file,source,anchor:"Embedded_"+id+".kt",...view})
    }
  }
  return {documents,extensions:[...extensions.keys()],owned}
}

export function embeddedChannel(messages,send,providers) {
  function receive(line) {
    let request
    try { request=JSON.parse(line) } catch { return }
    if (request?.event!=="embedded") return
    const {module,file,revision,text}=request
    const provider=providers.get(module)?.owned.get(file)
    if (!provider || !Number.isSafeInteger(revision) || typeof text!=="string") return
    const reply={event:"embedded",module,file,revision}
    try {
      const view=embeddedProjection(provider,file,text)
      send({...reply,regions:view?.regions ?? [],imports:view?.imports ?? [],analysisStart:view?.analysisStart ?? 0,
        prefix:view?.prefix ?? "",suffix:view?.suffix ?? ""})
    } catch(error) {
      send({...reply,error:String(error.message ?? error)})
    }
  }
  messages.on("line",receive)
  return {close(){messages.off("line",receive)}}
}
