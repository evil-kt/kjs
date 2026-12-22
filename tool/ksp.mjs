import { spawnSync } from "node:child_process"
import { mkdirSync, readdirSync } from "node:fs"
import { delimiter, join } from "node:path"

// KSP gets a private output tree. It can generate any number of components,
// not just a single pre-named entry point.
export function processKotlin(root, sources, module, work, tools) {
  const generated = join(work, "generated")
  const ksp = join(work, "ksp")
  for (const dir of [generated, join(ksp, "resources"), join(ksp, "classes"), join(ksp, "cache")]) {
    mkdirSync(dir, { recursive: true })
  }
  const language = tools.compilerOptions.languageVersion ?? tools.kotlinVersion.split(".").slice(0, 2).join(".")
  const result = spawnSync(tools.java, [
    "-cp", tools.ksp.join(delimiter), "com.google.devtools.ksp.cmdline.KSPJsMain",
    "-backend=JS", "-module-name=" + module, "-source-roots=" + sources.join(delimiter),
    "-libraries=" + [...(tools.includeStdlib ? [tools.stdlib] : []), ...tools.libraries].join(delimiter),
    ...(tools.friends.length ? ["-friends=" + tools.friends.join(delimiter)] : []),
    ...(Object.keys(tools.kspOptions).length ? ["-processor-options=" +
      Object.entries(tools.kspOptions).map(([key, value]) => {
        if ((key + value).includes(delimiter) || key.includes("=")) throw new Error("Invalid KSP option " + key)
        return key + "=" + value
      }).join(delimiter)] : []),
    "-project-base-dir=" + root, "-output-base-dir=" + ksp,
    "-kotlin-output-dir=" + generated, "-class-output-dir=" + join(ksp, "classes"),
    "-resource-output-dir=" + join(ksp, "resources"), "-caches-dir=" + join(ksp, "cache"),
    "-language-version=" + language, "-api-version=" + (tools.compilerOptions.apiVersion ?? language),
    tools.processors.join(delimiter),
  ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error("KSP failed\n" + result.stdout + result.stderr)
  return readdirSync(generated, { recursive: true }).filter(p => p.endsWith(".kt")).map(p => join(generated, p))
}
