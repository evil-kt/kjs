import { existsSync, readdirSync, rmSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { compileEnvironment } from "./compile.mjs"
import { environmentsAt, selectProject } from "./project.mjs"

// This tree is exclusively for standalone TS callers. Discard obsolete
// declarations on failure without touching any last-known-good executable.
export async function prepareTypes(root, {force, env}) {
  const cache=join(root,".kjs/ts")
  const path=file=>"./"+relative(root,file).split(sep).join("/")
  const paths={}, rootDirs=["."]
  try {
    const graph=environmentsAt(root,{typesOnly:true})
    const main=selectProject(graph,env)
    if (existsSync(cache)) {
      const keep=new Set(graph.map(p=>p.name))
      for (const name of readdirSync(cache)) {
        if (!keep.has(name)) rmSync(join(cache,name),{recursive:true,force:true})
      }
    }
    for (const p of env ? [...main.dependencies,main] : graph) {
      const result=await compileEnvironment(p,force)
      if (!result.types) continue
      paths["virtual:kotlin/"+p.name]=[path(result.types)]
      if (p===main) paths["virtual:kotlin"]=[path(result.types)]
      if (p.perFile) rootDirs.push(path(join(p.output,"kt")))
    }
    if (!Object.keys(paths).length)
      throw Error("kjs types needs a JS environment with compilerOptions.generateDts enabled")
    console.log("[kjs] Merge these mappings into the consuming tsconfig (relative to the project root)")
    console.log(JSON.stringify({compilerOptions:{allowArbitraryExtensions:true,rootDirs,paths}},null,2))
  } catch(error) {
    rmSync(cache,{recursive:true,force:true})
    throw error
  }
}
