import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { delimiter, join, relative } from "node:path"

// KSP gets a private output tree. It can generate any number of components,
// not just a single pre-named entry point.
export function processKotlin(root, sources, module, work, tools, changes) {
  const generated = join(work, "generated")
  const ksp = join(work, "ksp")
  for (const dir of [generated, join(ksp, "resources"), join(ksp, "classes"), join(ksp, "cache")]) {
    mkdirSync(dir, { recursive: true })
  }
  const language = tools.compilerOptions.languageVersion ?? tools.kotlinVersion.split(".").slice(0, 2).join(".")
  const result = spawnSync(tools.java, [
    "-cp", tools.ksp.join(delimiter), "com.google.devtools.ksp.cmdline.KSPJsMain",
    "-backend=JS", "-module-name=" + module, "-source-roots=" + sources.join(delimiter),
    ...(changes ? ["-incremental=true","-incremental-log=true",
      ...(changes.modified.length ? ["-modified-sources="+changes.modified.join(delimiter)] : []),
      ...(changes.removed.length ? ["-removed-sources="+changes.removed.join(delimiter)] : [])] : []),
    "-libraries=" + [...(tools.includeStdlib ? [tools.stdlib] : []), ...tools.libraries].join(delimiter),
    ...(tools.friends.length ? ["-friends=" + tools.friends.join(delimiter)] : []),
    ...(Object.keys(tools.kspOptions).length ? ["-processor-options=" +
      Object.entries(tools.kspOptions).map(([key, value]) => {
        if ((key + value).includes(delimiter) || key.includes("=")) throw new Error("Invalid KSP option " + key)
        return key + "=" + value
      }).join(delimiter)] : []),
    "-project-base-dir=" + root, "-output-base-dir=" + (changes ? work : ksp),
    "-kotlin-output-dir=" + generated, "-class-output-dir=" + join(ksp, "classes"),
    "-resource-output-dir=" + join(ksp, "resources"), "-caches-dir=" + join(ksp, "cache"),
    "-language-version=" + language, "-api-version=" + (tools.compilerOptions.apiVersion ?? language),
    tools.processors.join(delimiter),
  ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error("KSP failed\n" + result.stdout + result.stderr)
  return readdirSync(generated, { recursive: true }).filter(p => p.endsWith(".kt")).map(p => join(generated, p))
}

// KSP owns the dependency graph and the backups, including dependencies
// discovered by resolution. The log can only disqualify an incremental run.
// Never open, copy or remove a path obtained from a processor's log.
function ownership(root,work,sources,outputs) {
  const result={isolating:false,owners:[],processed:[]}
  if (!outputs.length) return result
  const inputs=new Set(sources.map(file=>relative(root,file)))
  const generated=new Map(outputs.map(file=>[relative(root,file),relative(work,file)]))
  let log
  try { log=readFileSync(join(work,"ksp/cache/logs/kspSourceToOutputs.log"),"utf8").replaceAll("\r\n","\n") }
  catch { return result }
  const [all,recent]=log.split("\n\n")
  if (!all.startsWith("Accumulated source to outputs map\n") ||
      !recent?.startsWith("Reprocessed sources and their outputs")) return result
  const known=new Set()
  for (const section of [all,recent]) {
    let source
    for (const line of section.split("\n").slice(1)) {
      if (line.startsWith("    ")) {
        const path=line.slice(4)
        if (!inputs.has(source) || !generated.has(path)) return result
        if (section===all) {
          known.add(path)
          result.owners.push({source,output:generated.get(path)})
        }
      } else if (line.startsWith("  ") && line.endsWith(":")) {
        source=line.slice(2,-1)
        if (section===recent && inputs.has(source)) result.processed.push(source)
      } else if (line) return result
    }
  }
  result.isolating=known.size===outputs.length
  return result
}

export class KspSession {
  constructor(p,work,tools) {
    this.p=p
    this.work=work
    this.tools=tools
    this.bindings=join(work,"ksp-inputs")
  }

  run(kotlin,bindings,changes={modified:[],removed:[]}) {
    // Keep the original KSP bindings. FIR replaces selected files in its
    // own directory after the first round.
    if (bindings) cpSync(bindings,this.bindings,{recursive:true})
    // KSP restores clean outputs from its private backups. Leaving previous
    // outputs here would also keep orphaned files after a deletion.
    for (const path of ["generated","ksp/resources","ksp/classes"])
      rmSync(join(this.work,path),{recursive:true,force:true})
    const generated=processKotlin(this.p.root,[...kotlin,this.bindings],this.p.module,this.work,this.tools,changes)
    this.stats=ownership(this.p.root,this.work,kotlin,generated)
    return generated
  }
}
