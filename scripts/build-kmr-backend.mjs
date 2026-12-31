import { existsSync } from "node:fs"
import { resolve, join } from "node:path"
import { execFileSync } from "node:child_process"

const root = resolve(import.meta.dirname, "..")
const home = resolve(process.env.KMR_HOME || join(root, "../kmr"))
const archive = resolve(process.env.KMR_IR_SOURCES || join(home, "compiler/ir/build/distributions/kmr-ir-common.zip"))
const wrapper = join(home, process.platform === "win32" ? "gradlew.bat" : "gradlew")
const gradle = process.env.GRADLE || (existsSync(wrapper) ? wrapper : "gradle")
const bootstrap = process.argv.includes("--bootstrap")
const raw = process.env.KMR_RAW_FIR_SOURCES || (!process.env.KMR_IR_SOURCES && existsSync(join(home,"compiler/raw-fir/build.gradle.kts"))
  ? join(home,"compiler/raw-fir/build/distributions/kmr-raw-fir-common.zip") : undefined)
const offline = process.env.KJS_OFFLINE === "1" || process.argv.includes("--offline")
const run = (project, ...tasks) => execFileSync(gradle, [
  "-p", project, "--max-workers=2", "--console=plain", ...(offline ? ["--offline"] : []), ...tasks,
], {cwd: root, stdio: "inherit", env: {...process.env, KMR_HOME: home, KMR_IR_SOURCES: archive,
  ...(bootstrap && raw ? {KMR_RAW_FIR_SOURCES:resolve(raw)} : {})}})

if (!process.env.KMR_IR_SOURCES && existsSync(join(home, "compiler/ir/build.gradle.kts"))) {
  run(join(home, "compiler/ir"), ":commonSourcesZip",
    ...(bootstrap || process.argv.includes("--full") ? [":raw-fir:commonSourcesZip", ":resolve:commonSourcesZip"] : []))
}
if (!existsSync(archive)) throw Error("Set KMR_IR_SOURCES to kmr-ir-common.zip or KMR_HOME to a KMR checkout")
run(join(root, "compiler/kmr"), ":compilerZip",
  ...(bootstrap ? [":frontend:stageJsFrontend", ":syntax-runtime:stageSyntax"] : []),
  ...(process.argv.includes("--full") ? [":frontend:jsDependencies", ":syntax-runtime:stageSyntax"] : []))
