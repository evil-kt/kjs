import { basename, join, normalize } from "node:path"
import ts from "typescript"
import { runtimeVersions } from "../lib/toolchain.js"
import { nativeVersion } from "../lib/native-stdlib.js"
import { typeContext } from "./typescript.mjs"
import { dependencies } from "./imports.mjs"
import { exportLocations } from "./export-locations.mjs"

// Resolve a single explicit TS export by declaration. Neither the dependency
// entry point nor any kjs binding plugin is executed during inspection.
function exportOrigin(p, specifier, name) {
  const pkg = specifier.split("/").slice(0,specifier.startsWith("@") ? 2 : 1).join("/")
  if (!dependencies(p.manifestData).has(pkg)) return
  if (p.config.dependencies && !p.config.dependencies.includes(pkg))
    return {specifier,name,status:"excluded",by:"dependencies"}
  const {options,roots} = typeContext(p)
  const path = join(p.root,"__kjs_why__.ts")
  const source = ts.createSourceFile(path,"import * as api from "+JSON.stringify(specifier),ts.ScriptTarget.Latest,true)
  const host = ts.createCompilerHost(options)
  const load = host.getSourceFile
  host.getSourceFile = (file,...args)=>normalize(file)===path ? source : load(file,...args)
  const program = ts.createProgram([path,...roots],options,host)
  const checker = program.getTypeChecker()
  const mod = checker.getSymbolAtLocation(source.statements[0].moduleSpecifier)
  const symbol = mod && checker.getExportsOfModule(mod).find(s=>s.name===name)
  if (!symbol) return {specifier,name,status:mod?"unknown-export":"unresolved"}
  const point=({file,line,column})=>({path:file,line,column})
  const declarations=exportLocations()(checker,symbol).map(d=>({
    ...point(d),name:d.identifier,source:d.source && point(d.source)
  }))
  return {specifier,name,status:"resolved",declarations}
}

const artifactMatches=(item,key)=>item.module===key || item.path===key || basename(item.path)===key ||
  item.providers?.includes(key)

export function explainEnvironment(p,query) {
  const {settings,platforms,types,packages}=p.trace
  const {inputs,options,roots}=typeContext(p)
  const key=query?.split("#")[0]
  const matches=value=>!query || value===query || value===key
  const origins=field=>settings[field] ?? []
  const artifacts=p.tools.packages.filter(pkg=>matches(pkg.name) ||
    [...pkg.libraries,...pkg.processors,...pkg.compilerPlugins].some(item=>artifactMatches(item,query)) ||
    pkg.plugins?.some(file=>file===query || basename(file)===query))
  const decisions=packages.filter(item=>matches(item.name) || artifacts.some(pkg=>pkg.manifest===item.manifest))
    .map(item=>{
      const rules={}
      for (const [role,decision] of Object.entries(item.roles)) {
        const field=role==="typescript" ? "dependencies" : role
        rules[role]={decision,configuredBy:origins(field).at(-1) ?? null}
        if (decision==="untrusted") rules[role].blockedBy=origins("trustedPlugins").at(-1) ?? p.manifest
        if (decision==="missing-platform") rules[role].requiredBy=item.manifest
      }
      return {...item,roles:rules}
    })
  const selectedPlatforms=platforms.filter(item=>matches(item.name) || matches(item.ref) ||
    item.ref.split("#")[0]===key || item.lib.includes(query) || item.globals.includes(query) ||
    item.types.some(v=>v===query || basename(v)===query) || item.libraries.some(v=>artifactMatches(v,query)))
  const declarations=types.map(item=>{
    const from=platforms.filter(p=>p.types.includes(item.name)).map(p=>p.file)
    if (p.config.typescript?.types?.includes(item.name)) from.push(...origins("typescript.types").slice(-1))
    return {...item,from:from.length ? from : inputs}
  })
  for (const file of roots) if (!declarations.some(d=>d.path===file)) declarations.push({name:basename(file),path:file,from:inputs})
  const runtimes=[]
  const native=p.tools.kotlin===nativeVersion && p.tools.compilerOptions.target!=="es5"
  if (p.tools.platforms.includes("kotlin")) runtimes.push({name:native?"@evil-kt/stdlib":"kotlin-stdlib-js",
    version:p.tools.sharedStdlib?.version ?? (native ? runtimeVersions.stdlib : p.tools.kotlin),
    source:!native ? "compiler" : p.tools.sharedStdlib && !p.tools.sharedStdlib.managed ? "installed" : "managed",
    from:platforms.find(item=>item.name==="kotlin")?.file})
  if (p.tools.coroutines) runtimes.push({name:"@evil-kt/coroutines",version:runtimeVersions.coroutines,
    source:"managed",from:p.config.coroutines ? origins("coroutines").at(-1) :
      p.dependencies.filter(dep=>dep.tools.coroutines).map(dep=>dep.name)})
  const details={
    settings, platforms:selectedPlatforms,
    localKlibs:p.localKlibs.filter(lib=>!query||artifactMatches(lib,query)),
    types:declarations.filter(d=>matches(d.name)||d.path===query||basename(d.path)===query),
    tsconfig:inputs,lib:options.lib,
    packages:decisions, runtimes:runtimes.filter(item=>matches(item.name)),
    modules:p.dependencies.filter(dep=>matches(dep.name)||matches(dep.module)||basename(dep.klib)===query)
      .map(dep=>({name:dep.name,klib:dep.klib,direct:p.dependsOn.includes(dep.name)})),
    projection:{enabled:p.tools.projection,configuredBy:origins("compilerPlugins").at(-1) ?? null}
  }
  if (!query) return details
  const exportName=query.slice(key.length+1)
  const symbol=exportName && !selectedPlatforms.some(d=>d.ref===query) ? exportOrigin(p,key,exportName) : undefined
  const matched = symbol ? symbol.status==="resolved" || symbol.status==="excluded" :
    !!(decisions.length || selectedPlatforms.length || details.types.length || details.modules.length || details.localKlibs.length ||
      details.runtimes.length || settings[query] || query==="kjs")
  return {name:p.name,query,matched,...details,artifacts,symbol}
}
