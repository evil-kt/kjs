import { existsSync } from "node:fs"
import { basename, join } from "node:path"
import { provision } from "../../lib/toolchain.js"
import { projectAt } from "../../tool/project.mjs"

// The historical Directory experiment also supports an explicitly requested
// local KVUE checkout. The Vite project always uses the manifest and lock.
export async function dependencies() {
  const project = projectAt(join(import.meta.dirname, "../../examples/kvue-vite"))
  const tools = await provision(project.tools)
  const home = process.env.KVUE_HOME
  if (home) {
    const version = project.tools.packages.find(pkg => pkg.name === "@icecreamqaq/kvue").version
    const local = (name, suffix = "", ext = "jar") => {
      const file = join(home, name, "build/libs", `${name}${suffix}-${process.env.KVUE_VERSION || version}.${ext}`)
      if (!existsSync(file)) throw new Error("Missing local KVUE artifact " + file)
      return file
    }
    const diagnostics = local("kvue-diagnostics-core", "-jvm")
    tools.libraries = [tools.libraries[0], local("kvue-runtime", "-js", "klib"), local("kvui", "-js", "klib")]
    tools.processors = [local("kvue-ksp"), local("kvue-codegen-core"), diagnostics,
      ...tools.processors.filter(path => basename(path).startsWith("kotlinpoet-"))]
    tools.plugins = [local("kvue-compiler-plugin"), diagnostics]
  }
  return { ...tools, tools }
}
