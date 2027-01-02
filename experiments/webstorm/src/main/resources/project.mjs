// Executed in a trusted project's root, never in the WebStorm process.
import { readFileSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"

const pkg = import.meta.resolve("@evil-kt/kjs/package.json")
const tool = name => import(new URL("tool/" + name + ".mjs", pkg))
const text = readFileSync(0, "utf8")
const { projectAt, matches } = await tool("project")
const project = projectAt(process.cwd())
const file = resolve(process.argv[1])

async function view() {
  if (file.endsWith(".kt")) {
    if (text && matches(project, file)) return {
      regions: [{ start: 0, end: text.length }], imports: [], analysisStart: 0
    }
    return
  }
  if (!matches({ ...project, include:["**/*.vue"] }, file) || !project.roots.some(root => {
    const path = relative(root, file)
    return !isAbsolute(path) && !path.startsWith(".." + sep)
  })) return
  const { bindingPlugins } = await tool("bindings")
  const providers = bindingPlugins(project).map(p => p.embeddedKotlin)
    .filter(p => p?.version === 1 && p.extensions.includes(".vue"))
  if (!providers.length) return
  if (providers.length > 1) throw Error("More than one embedded Kotlin provider for .vue")
  const { embeddedProjection } = await tool("embedded")
  return embeddedProjection(providers[0], file, text)
}

const projection = await view()
if (projection) {
  const tools = project.tools
  if (!tools.sharedStdlib?.klib) throw Error("Expected a kjs project with a shared Kotlin/JS standard library")
  const libraries = [tools.sharedStdlib.klib, ...tools.platformLibraries.map(lib => lib.path),
    ...tools.packages.flatMap(p => p.libraries.map(lib => lib.path))]
  console.log(JSON.stringify({ ...projection, libraries: [...new Set(libraries)] }))
}
