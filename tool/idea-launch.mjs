import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const installedHome = process.env.IDEA_HOME ?? join(homedir(), "Applications/IntelliJ IDEA.app/Contents")
const mac = process.platform === "darwin"
const info = JSON.parse(readFileSync(join(installedHome, mac ? "Resources/product-info.json" : "product-info.json"), "utf8"))
if (!info.buildNumber.startsWith("263.")) throw new Error("Set IDEA_HOME to the IDEA 2026.3 installation")
const command = process.argv[2] ?? "build"
const mode = ({"test-fir-klib":"test", "run-fir-klib":"run-klib"})[command] ?? command
const arg = process.argv[3]
const prepareOnly = arg === "--prepare" || process.argv.includes("--prepare")
const path = arg === "--prepare" ? undefined : arg
const { sandboxHome } = await import("./idea-home.mjs")
const { cacheRoot } = await import("../lib/toolchain.js")
const home = mode === "build" ? installedHome : await sandboxHome(resolve(installedHome),info.buildNumber)
const javaHome = join(home, "jbr", mac ? "Contents/Home" : "")
const java = join(javaHome, "bin/java")
const kotlinHome = join(home, "plugins/Kotlin/kotlinc")
if (!["idea", "build", "run", "run-jso", "run-types", "run-klib", "test"].includes(mode)) throw new Error("Invalid IDEA mode " + mode)
const test = mode === "test"
const overlay = test && process.env.KJS_TEST_OVERLAY === "1"
const query = ["run","test"].includes(mode) && ["query","directory"].includes(process.env.KJS_QUERY_DEMO) ? process.env.KJS_QUERY_DEMO : null
const environments = mode === "test" && process.env.KJS_TEST_ENVIRONMENTS === "1"
const jso = mode === "test" && process.env.KJS_TEST_JSO === "1"
const typeSystem = mode === "run-types" || mode === "test" && process.env.KJS_TEST_TYPES === "1"
const klib = command === "test-fir-klib" || mode === "run-klib" || test && process.env.KJS_TEST_KLIB === "1"
const pkg = JSON.parse(readFileSync(join(root, "package.json")))
const workspace = query ? mode+"-"+query : test && klib ? "klib" : test && typeSystem ? "types" : jso ? "jso" : environments ? "environments" : mode
const work = mode === "idea" ? join(cacheRoot,"idea","workspace-"+info.buildNumber+"-"+pkg.version) : join(root, ".kjs/idea-" + workspace)
const sandbox = join(work, "sandbox")
const classes = join(work, "classes")
const plugin = join(sandbox, "plugins/kjs")
const release = join(root, "release", "kjs-idea-" + pkg.version + ".zip")
const read = f => readFileSync(f, "utf8")
function invoke(exe, args, options = {}) {
  const result = spawnSync(exe, args, { cwd: root, stdio: "inherit", ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(exe + " failed: " + (result.signal ?? result.status))
}
const paths = dir => readdirSync(join(root,dir), {recursive: true}).filter(n => n.endsWith(".kt")).map(n => join(dir, n))
const sdk = ["lib", "plugins/java/lib", "plugins/java/lib/modules", "plugins/Kotlin/lib", "plugins/Kotlin/lib/modules"]
  .map(d => join(home, d)).filter(d => existsSync(d)).flatMap(d =>
    readdirSync(d).filter(n => n.endsWith(".jar")).map(n => join(d, n)))
const sources = [...paths("compiler/fir").filter(path => !path.endsWith("/JsFileIndex.kt")),
  "compiler/dev/Contract.kt", ...paths("idea/src"), ...(test ? paths("idea/test") : [])]
const fingerprint = createHash("sha256").update(home + info.buildNumber + info.minRequiredJavaVersion)
for (const src of sources) fingerprint.update(src).update(read(join(root,src)))
let xml = read(join(root,"idea/resources/META-INF/plugin.xml"))
if (test) xml = xml.replace('<extensions defaultExtensionNs="com.intellij">',
  '<extensions defaultExtensionNs="com.intellij"><appStarter id="kjsImportTest" implementation="dev.kjs.query.ShelfStarter"/>')
const key = fingerprint.update(xml).digest("hex")
const stamp = join(work, "key")
const jar = join(plugin, "lib/kjs.jar")
mkdirSync(join(plugin, "lib"), { recursive: true })
if (!existsSync(stamp) || !existsSync(jar) || read(stamp) !== key) {
  rmSync(classes, { recursive: true, force: true })
  mkdirSync(join(classes,"META-INF"), { recursive: true })
  console.log("[idea] compiling against", info.version, info.buildNumber)
  invoke(java, ["-Xmx2g", "-XX:ActiveProcessorCount=4", "--enable-native-access=ALL-UNNAMED",
    "--sun-misc-unsafe-memory-access=allow", "-Dkotlin.home=" + kotlinHome,
    "-cp", join(kotlinHome, "lib/*"), "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler", "-no-stdlib", "-no-reflect",
    "-jvm-target", String(info.minRequiredJavaVersion), "-classpath", sdk.join(delimiter), "-d", classes, ...sources])
  writeFileSync(join(classes, "META-INF/plugin.xml"), xml)
  rmSync(jar, { force: true })
  invoke("zip", ["-q", "-r", jar, "."], { cwd: classes })
  writeFileSync(stamp, key)
}
if (mode === "build") {
  mkdirSync(dirname(release), {recursive:true})
  rmSync(release, {force:true})
  invoke("zip", ["-q", "-r", release, "kjs"], {cwd: dirname(plugin)})
  console.log("[idea] plugin", release)
} else {
  const launch = info.launch.find(l => l.arch === (process.arch === "arm64" ? "aarch64":"amd64")) ?? info.launch[0]
  const vmOptions = launch.additionalJvmArguments.map(a => a.replaceAll("$APP_PACKAGE",dirname(home)).replaceAll("$IDE_HOME",home))
  const demo = join(root, klib ? "examples/klib/consumer" : typeSystem ? "examples/type-system" : jso || mode === "run-jso" ? "examples/kvue-jso" : environments ? "examples/environments" : "examples/kvue-vite")
  let project = path ? resolve(path) : mode === "run-jso" || mode === "run-types" || klib ? join(demo, "kotlin.json") : demo
  if (mode === "idea") project = resolve(path || ".")
  if (query && !test) {
    const { prepareQuery } = await import("../experiments/query/project.mjs")
    const app = mkdtempSync(join(work,"demo-"))
    prepareQuery(app,query==="directory")
    project = join(app,"kotlin.json")
  }
  if (mode === "run-klib" && !path) {
    const { interactiveConsumer } = await import("../scripts/klib.mjs")
    project = join(await interactiveConsumer(work),"kotlin.json")
  }
  if (prepareOnly) {
    console.log("[kjs] IDEA sandbox ready",project)
    process.exit(0)
  }
  if (test) {
    const disabled = join(sandbox, "config/disabled_plugins.txt")
    mkdirSync(dirname(disabled), { recursive: true })
    const plugins = new Set(existsSync(disabled) ? read(disabled).trim().split("\n") : [])
    for (const id of ["com.intellij.gradle", "com.android.tools.gradle.dcl", "org.jetbrains.idea.gradle.dsl",
      "org.jetbrains.plugins.gradle", "intellij.ktor"]) plugins.add(id)
    writeFileSync(disabled, [...plugins].join("\n") + "\n")
    const temp = mkdtempSync(join(tmpdir(), "kjs-idea-"))
    project = join(temp, klib ? "shelf-klib" : typeSystem ? "shelf-types" : jso ? "shelf-jso" : environments ? "shelf-environments" : "shelf-standalone")
    if (overlay) {
      project = join(temp,"shelf-overlay")
      const {stageShelf} = await import("../scripts/shelf-project.mjs")
      stageShelf(project,true,true,true)
      const file = join(project,"src/HeaderTitle.kt")
      writeFileSync(file,read(file).replace('"私人阅读空间"','noSuchTitle()'))
      invoke("npm", ["install","--ignore-scripts","--no-audit","--no-fund"],{cwd:project})
    } else if (query) {
      project = join(temp,"shelf-"+query)
      const { prepareQuery } = await import("../experiments/query/project.mjs")
      prepareQuery(project,query==="directory")
    } else if (klib) {
      const { stageConsumer, installConsumer, isolateTestConsumer } = await import("../scripts/klib.mjs")
      stageConsumer(project)
      installConsumer(project)
      isolateTestConsumer(project, temp)
      // Resolve compiler and IDE sources relative to the installed npm
      // module, even when the launcher is invoked in an unrelated directory.
      invoke(process.execPath, [join(project,"node_modules/kjs/bin/kjs.mjs"),"idea","--prepare"], { cwd:project })
    } else {
      const files = jso || typeSystem ? ["src"] : environments ? ["base.json", "host.json", "host.d.ts", "cli", "shared", "web"] : ["src", "vendor"]
      if (jso) cpSync(join(root, "examples/kvue-vite/vendor"), join(temp, "kvue-vite/vendor"), { recursive: true })
      for (const file of ["kotlin.json", ...files]) cpSync(join(demo, file), join(project, file), {recursive:true})
      if (!jso && !typeSystem && !environments)
        writeFileSync(join(project,"src/extra.js"),"export function additional() { return 1 }\n")
      if (typeSystem) {
        const manifest = join(project,"kotlin.json")
        const options = JSON.parse(read(manifest))
        options.typescript.npm.vue.push("useModel", "defineEmits")
        writeFileSync(manifest,JSON.stringify(options,null,2))
        cpSync(join(root, "integration/generics/Editor.kt"),join(project, "src/Editor.kt"))
        const api = join(project, "src/api.ts")
        const props = Array.from({ length: 500 }, (_, i) => `child${i}: { id: number }`).join("; ")
        writeFileSync(api, read(api) + `
interface Wide { name: string; ${props} }
export function wide(): Wide { return {} as Wide }
export function choose(x:"a"):string
export function choose(x:string):number
export function choose(x:string):string|number { return x === "a" ? "ok" : 1 }
`)
        writeFileSync(join(project, "src/Policy.kt"), `
package policy
import dev.kjs.tables.choose
fun result(): Double = choose("a")
fun invalid() = choose(false)
`)
      }
      invoke("npm", ["pack", "--silent", "--pack-destination", temp])
      const sample = JSON.parse(read(join(demo, "package.json")))
      sample.devDependencies.kjs = "file:../kjs-" + pkg.version + ".tgz"
      writeFileSync(join(project, "package.json"), JSON.stringify(sample, null, 2))
      invoke("npm", ["install", "--no-fund", "--no-audit", "--ignore-scripts", "--package-lock=false"], {cwd:project})
    }
    const guard = join(temp, "guard")
    mkdirSync(guard)
    for (const name of ["java","gradle","gradlew","mvn","webpack"]) {
      writeFileSync(join(guard,name), '#!/bin/sh\necho "$0" >> "$GRADLE_USER_HOME/forbidden"\nexit 97\n', {mode:0o755})
    }
  }
  console.log("[idea] opening", project)
  const args = [...vmOptions, "-Xmx2200m","-XX:ActiveProcessorCount=4","-Didea.home.path="+home,
    "-Didea.config.path="+join(sandbox,"config"), "-Didea.system.path="+join(sandbox,"system"),
    "-Didea.plugins.path="+join(sandbox,"plugins"), "-Didea.log.path="+join(sandbox,"log"),
    "-Didea.is.internal=false", "-Didea.no.platform.update=true", "-Didea.no.plugins.update=true",
    "-Dintellij.startup.wizard=false",
    "-Didea.suppress.statistics.report=true", "-Didea.is.integration.test="+test,
    "-Dide.no.platform.update=true", "-Dsplash=false","-Dfile.encoding=UTF-8",
    "-Djava.nio.file.spi.DefaultFileSystemProvider=com.intellij.platform.core.nio.fs.MultiRoutingFileSystemProvider",
    ...(test ? ["-Djava.awt.headless=true"] : []),
    "-cp", launch.bootClassPathJarNames.map(n=>join(home,"lib",n)).join(delimiter),launch.mainClass,
    ...(test ? ["kjsImportTest"] : []), project]
  const env = {...process.env, KJS_NODE: process.execPath}
  delete env.KJS_SOCKET
  if (test) {
    if (typeSystem || klib) env.KJS_INFERENCE_TRACE = join(dirname(project),"types.tsv")
    env.GRADLE_USER_HOME = join(dirname(project), "guard")
    env.JAVA_HOME = env.GRADLE_USER_HOME
    env.PATH = env.GRADLE_USER_HOME + delimiter + process.env.PATH
  }
  if (overlay) {
    const {verifyNavigation} = await import("../scripts/idea-overlay.mjs")
    await verifyNavigation(project,java,args,env,process.argv.includes("--browser"))
  } else invoke(java, args, {env, ...(test ? {timeout: 420000} : {})})
  if (test && !existsSync(join(project,".kjs/verified"))) throw new Error("IDEA did not complete its checks")
  if (test) {
    if (existsSync(join(env.GRADLE_USER_HOME, "forbidden"))) throw new Error("Build tool guard was called")
    if (typeSystem) {
      const log = read(env.KJS_INFERENCE_TRACE).trim().split("\n").map(l=>l.split("\t"))
      const vue = log.filter(([,route,name])=>name.startsWith("vue.") && route!=="cache")
      for (const fn of ["ref","computed","reactive","shallowReactive","watch","effect","useModel","stop","defineEmits"]) {
        if (!vue.some(r=>r[2]==="vue."+fn)) throw Error("No local evidence for " + fn)
      }
      const failures = vue.filter(([,route,,,,,why])=>!["local","prepared"].includes(route) && !(route==="dynamic"&&!why))
      if (failures.length) throw Error("Unexpected Vue fallback " + JSON.stringify(failures))
      console.log("[idea] Vue calls with JVM type checking",vue.length)
    }
    // Add the TypeScript editor config only after IDEA imported the bare manifest.
    if (klib) {
      const log = read(env.KJS_INFERENCE_TRACE).trim().split("\n").map(l => l.split("\t"))
      for (const fn of ["record", "field", "describe"]) {
        if (!log.some(([,route,name]) => route === "local" && name === fn)) throw Error("Missing KLIB call " + fn)
      }
      if (log.some(([,route]) => !["local", "cache"].includes(route))) throw Error("Unexpected KLIB route " + JSON.stringify(log))
      console.log("[idea] KLIB calls resolved locally, no TS queries")
    }
    if (!overlay && !query && !environments && !jso && !typeSystem && !klib) {
      cpSync(join(demo,"tsconfig.json"),join(project,"tsconfig.json"))
      invoke(process.execPath, [join(project,"node_modules/typescript/bin/tsc"), "--noEmit"], {cwd:project})
      console.log("[idea] standalone package and reverse TS imports passed")
    }
    rmSync(dirname(project), {recursive:true,force:true})
  }
}
