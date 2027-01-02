// Executed in a trusted project's root, never in the WebStorm process.
import { readFileSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"

const pkg = import.meta.resolve("@evil-kt/kjs/package.json")
const tool = name => import(new URL("tool/" + name + ".mjs", pkg))
const text = readFileSync(0, "utf8")
const { projectAt, matches } = await tool("project")
const project = projectAt(process.cwd())
const file = resolve(process.argv[1])

async function npmBindings(header) {
  const { kotlinImports, discoverImports } = await tool("imports")
  const requested = new Map()
  for (const { parts, name } of kotlinImports(header, file)) {
    if (parts[0] !== "npm" || name === "*") continue
    const pkg = parts.join(".")
    if (!requested.has(pkg)) requested.set(pkg, new Set())
    requested.get(pkg).add(name)
  }
  if (!requested.size) return []

  // discoverImports checks declared dependencies and module aliases. It merges
  // the saved header with additions, so retain only the live draft's exports.
  const imports = discoverImports(project, [file], [], { idea: true, additions: new Map([[file, header]]) })
  imports.entries = imports.entries.flatMap(entry => {
    const names = requested.get(entry.pkg)
    if (!names) return []
    const sites = new Map([...entry.sites].filter(([name]) => names.has(name)))
    return sites.size ? [{ ...entry, sites, exports: [...sites.keys()] }] : []
  })
  if (!imports.entries.length) return []
  const { projectApi } = await tool("api")
  const api = projectApi(project, undefined, { idea: true })
  return imports.entries.map(({ alias }) => ({
    code: api.npm.get(alias),
    definitions: Object.fromEntries((api.navigation.get(alias) ?? []).map(
      ({ name, file, offset, identifier }) => [name, { file, offset, identifier: identifier ?? name }]))
  }))
}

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
  const bindings = await npmBindings(file.endsWith(".kt") ? text : projection.imports.join("\n"))
  console.log(JSON.stringify({ ...projection, libraries: [...new Set(libraries)], bindings }))
}
