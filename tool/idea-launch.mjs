import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { kmrJar, kmrFiles } from "./kmr.mjs"

const root = resolve(import.meta.dirname, "..")
const installedHome = process.env.IDEA_HOME ?? join(homedir(), "Applications/IntelliJ IDEA.app/Contents")
const mac = process.platform === "darwin"
const info = JSON.parse(readFileSync(join(installedHome, mac ? "Resources/product-info.json" : "product-info.json"), "utf8"))
if (!info.buildNumber.startsWith("263.")) throw new Error("Set IDEA_HOME to the IDEA 2026.3 installation")
const command = process.argv[2] ?? "build"
const mode = ({"test-fir-klib":"test", "run-fir-klib":"run-klib"})[command] ?? command
// Keep the earlier archive location for pack:idea:stock. Every launch
// uses the installed Kotlin plugin without adapting its compiler JARs.
const stock = process.argv.includes("--stock")
const arg = process.argv[3] === "--stock" ? undefined : process.argv[3]
const prepareOnly = arg === "--prepare" || process.argv.includes("--prepare")
const path = arg === "--prepare" ? undefined : arg
const { cacheRoot } = await import("../lib/toolchain.js")
const home = resolve(installedHome)
console.log("[idea] stock IDEA and bundled Kotlin",home)
const javaHome = join(home, "jbr", mac ? "Contents/Home" : "")
const java = join(javaHome, "bin/java")
const kotlinHome = join(home, "plugins/Kotlin/kotlinc")
if (!["idea", "build", "run", "run-jso", "run-types", "run-klib", "test"].includes(mode)) throw new Error("Invalid IDEA mode " + mode)
const test = mode === "test"
const installed = test && process.argv.includes("--installed")
const embeddedFixture = test && process.env.KJS_TEST_EMBEDDED_PROJECT
const languageTest = installed && process.env.KJS_TEST_LANGUAGE==="1"
const editorDemo = test && process.env.KJS_TEST_EDITOR==="1"
const overlay = test && process.env.KJS_TEST_OVERLAY === "1"
const bindings = test && process.env.KJS_TEST_BINDINGS === "1"
const store = test && process.env.KJS_TEST_STORE === "1"
const coroutines = test && process.env.KJS_TEST_COROUTINES === "1"
const collections = test && process.env.KJS_TEST_COLLECTIONS === "1"
const diagnostics = test && process.env.KJS_TEST_DIAGNOSTICS === "1"
const live = test && process.env.KJS_TEST_LIVE === "1"
const references = test && (live || process.env.KJS_TEST_REFERENCES === "1")
const query = ["run","test"].includes(mode) && ["query","directory"].includes(process.env.KJS_QUERY_DEMO) ? process.env.KJS_QUERY_DEMO : null
const environments = mode === "test" && process.env.KJS_TEST_ENVIRONMENTS === "1"
const jso = mode === "test" && process.env.KJS_TEST_JSO === "1"
const typeSystem = mode === "run-types" || mode === "test" && process.env.KJS_TEST_TYPES === "1"
const klib = command === "test-fir-klib" || mode === "run-klib" || test && process.env.KJS_TEST_KLIB === "1"
const pkg = JSON.parse(readFileSync(join(root, "package.json")))
const workspace = query ? mode+"-"+query : test && klib ? "klib" : test && typeSystem ? "types" : jso ? "jso" : environments ? "environments" : mode
const variant = installed ? "-installed" : "-stock"
const work = mode === "idea" ? join(cacheRoot,"idea","workspace-"+info.buildNumber+"-"+pkg.version+variant) : join(root, ".kjs/idea-" + workspace+variant)
const sandbox = join(work, "sandbox")
const classes = join(work, "classes")
const plugin = join(sandbox, installed ? "plugins/kjs-test" : "plugins/kjs")
const installedJar = join(sandbox,"plugins/kjs/lib/kjs.jar")
const release = join(root, "release", stock ? (process.argv.includes("--store") ? "native-idea" : "stock-idea") : "", "kjs-idea-" + pkg.version + ".zip")
const read = f => readFileSync(f, "utf8")
function invoke(exe, args, options = {}) {
  const result = spawnSync(exe, args, { cwd: root, stdio: "inherit", ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(exe + " failed: " + (result.signal ?? result.status))
}
const paths = dir => readdirSync(join(root,dir), {recursive: true}).filter(n => n.endsWith(".kt")).map(n => join(dir, n))
const javascript = existsSync(join(home,"plugins/javascript-plugin/lib/modules/intellij.javascript.backend.jar"))
if (live && !javascript) throw Error("Live TS tests require the bundled JavaScript plugin")
const sdk = ["lib", "plugins/java/lib", "plugins/java/lib/modules", "plugins/Kotlin/lib", "plugins/Kotlin/lib/modules",
    "plugins/javascript-plugin/lib","plugins/javascript-plugin/lib/modules"]
  .map(d => join(home, d)).filter(d => existsSync(d)).flatMap(d =>
    readdirSync(d).filter(n => n.endsWith(".jar")).map(n => join(d, n)))
const sources = [...(installed ? [] : [...paths("compiler/fir").filter(path => !path.endsWith("/JsFileIndex.kt")),
  "compiler/dev/Contract.kt", ...paths("idea/src")]),
  ...(test ? [...paths("idea/test-support"), ...paths(live?"idea/live-test/src":"idea/test")] : [])]
  .filter(path=>javascript || !path.endsWith("/IdeaTypeScript.kt"))
const fingerprint = createHash("sha256").update(home + info.buildNumber + info.minRequiredJavaVersion)
const kmr = installed ? null : readFileSync(join(root,kmrJar))
if (kmr) {
  sdk.push(join(root,kmrJar))
  fingerprint.update(kmr)
}
for (const src of sources) fingerprint.update(src).update(read(join(root,src)))
let xml = read(join(root,"idea/resources/META-INF/plugin.xml"))
const tsDescriptor = read(join(root,"idea/resources/META-INF/kjs-typescript.xml"))
if (javascript) fingerprint.update(tsDescriptor)
else xml = xml.replace(/<depends optional="true" config-file="kjs-typescript.xml">JavaScript<\/depends>/,"")
if (installed) {
  const {installPlugin}=await import("../scripts/idea-installed.mjs")
  xml=installPlugin(release,installedJar,pkg.version)
  fingerprint.update(readFileSync(installedJar))
  sdk.push(installedJar)
} else if (test) xml = xml.replace('<extensions defaultExtensionNs="com.intellij">',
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
    "-jvm-target", String(info.minRequiredJavaVersion), "-classpath", sdk.join(delimiter),
    ...(installed ? ["-Xfriend-paths="+installedJar] : []), "-d", classes, ...sources])
  if (kmr) for (const [name,data] of Object.entries(kmrFiles(kmr))) {
    if (name.startsWith("dev/evilkt/kmr/k2/")) continue // CLI compiler ABI, never IDEA's
    const file = join(classes,name)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,data,{flag:"wx"})
  }
  writeFileSync(join(classes, "META-INF/plugin.xml"), xml)
  if (!installed && javascript) writeFileSync(join(classes,"META-INF/kjs-typescript.xml"),tsDescriptor)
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
  const demo = join(root, coroutines ? "examples/async-books" : collections ? "examples/native-collections" : diagnostics ? "integration/diagnostics" : store ? "examples/native-store" : references ? "examples/idea-references" : bindings ? "examples/vue-bindings" : klib ? "examples/klib/consumer" : typeSystem ? "examples/type-system" : jso || mode === "run-jso" ? "examples/kvue-jso" : environments ? "examples/environments" : "examples/kvue-vite")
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
    project = join(temp, store ? "shelf-store" : references ? "shelf-references" : bindings ? "shelf-bindings" : klib ? "shelf-klib" : typeSystem ? "shelf-types" : jso ? "shelf-jso" : environments ? "shelf-environments" : "shelf-standalone")
    if (live) project = join(temp,"shelf-live")
    if (diagnostics) project = join(temp,"shelf-diagnostics")
    if (coroutines) project = join(temp,"shelf-coroutines")
    if (collections) project = join(temp,"shelf-collections")
    if (embeddedFixture) {
      project = join(temp,"shelf-embedded")
      mkdirSync(project)
      for (const name of ["src","kotlin.json","package.json","embedded-test.json"])
        cpSync(join(embeddedFixture,name),join(project,name),{recursive:true})
      if (installed) writeFileSync(join(project,"tsconfig.json"),'{"compilerOptions":{"target":"ES2022","module":"esnext","moduleResolution":"bundler","skipLibCheck":true}}')
      cpSync(join(root,"release/npm/evil-kt-kjs-"+pkg.version+".tgz"),join(project,"cli.tgz"))
      cpSync(join(root,"release/npm/evil-kt-stdlib-"+pkg.version+"-2.5.0.tgz"),join(project,"stdlib.tgz"))
      invoke("npm",["install","--ignore-scripts","--no-audit","--no-fund"],{cwd:project})
    } else if (languageTest) {
      const {stageLanguageProjects}=await import("../scripts/idea-language.mjs")
      project=await stageLanguageProjects(temp,process.env.KJS_TEST_CLI_ARCHIVE ?? join(root,"release/npm/evil-kt-kjs-"+pkg.version+".tgz"))
    } else if (overlay) {
      project = join(temp,"shelf-overlay")
      const {stageShelf} = await import("../scripts/shelf-project.mjs")
      stageShelf(project,true,true,true)
      const file = join(project,"src/HeaderTitle.kt")
      writeFileSync(file,read(file).replace('"私人阅读空间"','noSuchTitle()'))
      invoke("npm", ["install","--ignore-scripts","--no-audit","--no-fund"],{cwd:project})
    } else if (installed && editorDemo) {
      const {extract}=await import("tar")
      mkdirSync(project,{recursive:true})
      await extract({file:join(root,"release/kvue-idea-starter.tar.gz"),cwd:project,strip:1,strict:true})
      invoke("npm", ["ci","--ignore-scripts","--no-fund","--no-audit"], {cwd:project})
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
      invoke(process.execPath, [join(project,"node_modules/@evil-kt/kjs/bin/kjs.mjs"),"idea","--prepare"], { cwd:project })
    } else {
      const files = diagnostics ? ["src","edits.txt"] : bindings ? ["src","adapter"] : jso || typeSystem || references || store || collections || coroutines ? ["src"] : environments ? ["base.json", "host.json", "host.d.ts", "cli", "shared", "web"] : ["src", "vendor"]
      if (jso || bindings) cpSync(join(root, "examples/kvue-vite/vendor"), join(temp, "kvue-vite/vendor"), { recursive: true })
      for (const file of ["kotlin.json", ...files]) cpSync(join(demo, file), join(project, file), {recursive:true})
      if (references && !live && process.env.KJS_TEST_KMR==="1") {
        cpSync(join(demo,"roundtrip"),join(project,"src"),{recursive:true})
        if (process.env.KJS_TEST_FLOW==="1") cpSync(join(demo,"flow"),join(project,"src"),{recursive:true})
        if (process.env.KJS_TEST_CALLS==="1") cpSync(join(demo,"calls"),join(project,"src"),{recursive:true})
        if (process.env.KJS_TEST_HIGHER==="1") cpSync(join(demo,"higher"),join(project,"src"),{recursive:true})
        if (process.env.KJS_TEST_CONTAINERS==="1") cpSync(join(demo,"containers"),join(project,"src"),{recursive:true})
      }
      if (environments) {
        const config=join(project,"kotlin.json")
        const graph=JSON.parse(read(config)), web=graph.find(e=>e.name==="web")
        if (process.env.KJS_TEST_SECONDARY==="1") graph.find(e=>e.name==="cli").name="app"
        graph.push({...web,name:"server",output:{type:"library"},platform:["node","#host"]})
        web.platform=["browser","./client.json"]
        writeFileSync(config,JSON.stringify(graph))
        writeFileSync(join(project,"client.json"),JSON.stringify({name:"client",types:["./client.d.ts"],bindings:{globals:["hostInfo"]}}))
        writeFileSync(join(project,"client.d.ts"),"declare const hostInfo: { title: string }")
        writeFileSync(join(project,"web/Current.kt"),"package sample.web\nimport dev.kjs.globals.hostInfo\nfun label() = hostInfo.title\n")
      }
      if (live) {
        cpSync(join(demo,"tsconfig.json"),join(project,"tsconfig.json"))
        const labels=join(project,"src/labels.ts"), book=join(project,"src/Book.kt")
        writeFileSync(labels,read(labels)+'\nexport async function previewBook() {return {id: 1, title: "TS"} as const}\n'+
          'export async function otherBook() {return {id: 1, isbn: "2"} as const}\n')
        writeFileSync(book,read(book).replace("import local.labels.decorate","import local.labels.decorate\nimport local.labels.previewBook\nimport local.labels.otherBook"))
        for (const file of ["probe.ts","Summary.kt"]) cpSync(join(root,"idea/live-test/fixtures",file),join(project,"src",file))
        if (process.env.KJS_LIVE_MODULE==="1") {
          const config=join(project,"kotlin.json")
          const options=JSON.parse(read(config))
          options.compilerOptions={freeCompilerArgs:["-Xir-per-module"]}
          writeFileSync(config,JSON.stringify(options,null,2))
          for (const name of ["probe.ts","catalog.ts","BookCard.vue","reader.js"]) {
            const file=join(project,"src",name)
            writeFileSync(file,read(file).replace(/\.\/(?:Book|Summary|Reader)\.kt/g,"virtual:kotlin"))
          }
        }
      }
      if (!diagnostics && !store && !collections && !coroutines && !references && !bindings && !jso && !typeSystem && !environments)
        writeFileSync(join(project,"src/extra.js"),"export function additional() { return 1 }\n")
      if (store) {
        writeFileSync(join(project,"src/reexport.ts"),'export { default as Catalog } from "./store.js"; export type { Book as Reading, default as ReadCatalog } from "./store.js"\n')
        writeFileSync(join(project,"src/extra.ts"),'export interface More { readonly isbn: string }\nexport interface Book { readonly edition: string }\n')
      }
      if (bindings) {
        const sample=join(root,"integration/fixtures/generic-slot")
        cpSync(join(sample,"Grid.vue"),join(project,"src/components/Grid.vue"))
        cpSync(join(sample,"GridUse.kt"),join(project,"src/GridUse.kt"))
      }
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
      if (installed) cpSync(join(demo,"tsconfig.json"),join(project,"tsconfig.json"))
      const candidate=process.env.KJS_TEST_CLI_ARCHIVE ?? (installed ? join(root,"release/npm/evil-kt-kjs-"+pkg.version+".tgz") : undefined)
      if (candidate) cpSync(resolve(candidate),join(temp,pkg.name.slice(1).replace("/", "-")+"-"+pkg.version+".tgz"))
      else invoke("npm", ["pack", "--silent", "--pack-destination", temp])
      const sample = JSON.parse(read(join(demo, "package.json")))
      if (jso || live) {
        const {nativeContractFixture,nativeProbe}=await import("../scripts/native-contract-fixture.mjs")
        const lib=await nativeContractFixture(join(temp,"plain"))
        const dir=join(temp,"native-bridge")
        mkdirSync(join(dir,"klib"),{recursive:true})
        cpSync(lib,join(dir,"klib/bridge.klib"))
        const config=join(project,"kotlin.json")
        writeFileSync(config,JSON.stringify({...JSON.parse(read(config)),localKlibs:["../native-bridge/klib"]}))
        if (jso) writeFileSync(join(project,"src/Native.kt"),nativeProbe)
      }
      if (editorDemo) {
        cpSync(join(root,"examples/kvue-editor"),join(project,"editor"),{recursive:true})
        sample.devDependencies["@kjs-example/kvue-editor"]="file:./editor"
      }
      if (references && !live) {
        if (process.env.KJS_TEST_SLOTS==="1") {
          cpSync(join(demo,"slots"),join(project,"src"),{recursive:true})
          cpSync(join(root,"examples/vue-bindings/adapter"),join(project,"adapter"),{recursive:true})
          const kvue="icecreamqaq-kvue-0.0.2.tgz"
          cpSync(join(root,"examples/kvue-vite/vendor",kvue),join(project,kvue))
          sample.dependencies["@icecreamqaq/kvue"]="file:./"+kvue
          sample.devDependencies["@kjs-example/vue-bindings"]="file:./adapter"
        }
        const {navigationFixture,navigationKotlin}=await import("../scripts/navigation-fixture.mjs")
        const library=join(temp,"catalog")
        navigationFixture(library)
        invoke("npm",["pack","--silent","--ignore-scripts","--pack-destination",temp],{cwd:library})
        sample.dependencies.catalog="file:../catalog-1.0.0.tgz"
        writeFileSync(join(project,"src/Navigation.kt"),navigationKotlin)
        writeFileSync(join(project,"src/publication.ts"),"export function printing() { return { publisher: 'press' } }\n")
      }
      if (store) {
        sample.devDependencies.vue = "3.5.44"
        const {stageStoreLibrary}=await import("../scripts/idea-store.mjs")
        await stageStoreLibrary(project,sample)
      }
      sample.devDependencies[pkg.name] = "file:../" + pkg.name.slice(1).replace("/", "-") + "-" + pkg.version + ".tgz"
      writeFileSync(join(project, "package.json"), JSON.stringify(sample, null, 2))
      invoke("npm", ["install", "--no-fund", "--no-audit", "--ignore-scripts", "--package-lock=false"], {cwd:project})
      if (bindings) {
        const {npmBindingFixture,npmDslFixture}=await import("../scripts/npm-binding-fixture.mjs")
        const put=(name,data)=>{
          const dest=join(project,name)
          mkdirSync(dirname(dest),{recursive:true})
          writeFileSync(dest,typeof data==="string"?data:JSON.stringify(data))
        }
        const {source}=npmBindingFixture(put)
        put("src/Badge.kt",npmDslFixture(put))
        put("node_modules/views/package.json",{name:"views",version:"1.0.0",kjs:{format:1,plugins:["./index.mjs"]}})
        put("node_modules/views/index.mjs",`
          const type="<T>(row:T)=>{readonly row:T}"
          export default {name:"views",
            projectExports(){return [{name:"makeCard",origin:"CardView",factory:"cardFactory",type}]},
            editor:{version:1,annotations:["views.View"],projectionAnnotations:["views.View"],project({classes}){
              return {exports:classes.flatMap(c=>c.annotations["views.View"]?
                [{name:c.annotations["views.View"].name,owner:c.anchor,type}]:[])}
            }}
          }`)
        put("src/Views.kt",`package views
          annotation class View(val name:String)
          open class BaseView
          @View("makeCard") class CardView : BaseView()
          fun cardFactory():dynamic = js("(function(row){return {row:row}})")
        `)
        sample.dependencies.views="1"
        const {structuralInputs}=await import("../scripts/structural-input-fixture.mjs")
        put("src/Cells.kt",structuralInputs(put))
        sample.dependencies["typed-cells"]="1"
        Object.assign(sample.dependencies,{widgets:"1",format:"1",legacy:"1",badges:"1","sample-controls":"1"})
        writeFileSync(join(project,"package.json"),JSON.stringify(sample,null,2))
        writeFileSync(join(project,"src/Npm.kt"),"package widgetsTest\n"+source)
      }
    }
    if (process.env.KJS_TEST_MISSING==="1") renameSync(join(project,"node_modules/vue"),join(temp,"restore-vue"))
    const guard = join(temp, "guard")
    mkdirSync(guard)
    for (const name of ["java","gradle","gradlew","mvn","webpack"]) {
      const probe = name==="java" ? 'if [ "$#" = 1 ] && [ "$1" = -version ]; then exit 97; fi\n' : ""
      writeFileSync(join(guard,name), '#!/bin/sh\n'+probe+'echo "$0" >> "$GRADLE_USER_HOME/forbidden"\nexit 97\n', {mode:0o755})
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
    ...(live && process.env.KJS_LIVE_CONTROL==="1" ? ["-Dtypescript.service.geterr.delayMs=0"] : []),
    "-cp", launch.bootClassPathJarNames.map(n=>join(home,"lib",n)).join(delimiter),launch.mainClass,
    ...(test ? ["kjsImportTest"] : []), project]
  const env = {...process.env, KJS_NODE: process.execPath}
  delete env.KJS_SOCKET
  if (installed) {
    // The installed app must discover Node and kjs independently. Preserve
    // only test controls needed by the starter for the staged fixture.
    const keep = ["KJS_CACHE","KJS_TEST_EDITOR"]
    if (live) keep.push("KJS_LIVE_MODULE","KJS_LIVE_DIAGNOSTICS_FIRST","KJS_LIVE_SAVE")
    for (const key of Object.keys(env)) if (key.startsWith("KJS_") && !keep.includes(key)) delete env[key]
  }
  if (test) {
    if (typeSystem || klib) env.KJS_INFERENCE_TRACE = join(dirname(project),"types.tsv")
    env.GRADLE_USER_HOME = join(dirname(project), "guard")
    env.JAVA_HOME = env.GRADLE_USER_HOME
    env.PATH = env.GRADLE_USER_HOME + delimiter + process.env.PATH
  }
  if (overlay) {
    const {verifyNavigation} = await import("../scripts/idea-overlay.mjs")
    await verifyNavigation(project,java,args,env,process.argv.includes("--browser"))
  } else invoke(java, args, {env, ...(installed ? {cwd:dirname(project)} : {}), ...(test ? {timeout: 420000} : {})})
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
    if (live && process.env.KJS_LIVE_SAVE==="1") {
      const cli=join(project,"node_modules/@evil-kt/kjs/bin/kjs.mjs")
      const result=spawnSync(process.execPath,[cli,"check"],{cwd:project,env,encoding:"utf8"})
      // probe.ts deliberately contains errors. The saved field must be
      // accepted while the control error and absent function remain visible.
      if (!result.status || !/probe\.ts.*TS2322/.test(result.stderr) ||
          !/TS2339.*latestEdition/.test(result.stderr) || /TS2339.*'edition'/.test(result.stderr))
        throw Error("Saved CLI diagnostics disagree with the live editor: "+result.stderr)
      console.log("[live] saved CLI diagnostics agree with the editor")
    }
    if (references && !live) {
      cpSync(join(project,".kjs/renamed"),join(project,"src"),{recursive:true})
      invoke(process.execPath,[join(project,"node_modules/@evil-kt/kjs/bin/kjs.mjs"),"check","--force"],{cwd:project})
      console.log("[references] renamed sources pass Kotlin and TypeScript checks")
    }
    if (klib) {
      const log = read(env.KJS_INFERENCE_TRACE).trim().split("\n").map(l => l.split("\t"))
      for (const fn of ["record", "field", "describe"]) {
        if (!log.some(([,route,name]) => route === "local" && name === fn)) throw Error("Missing KLIB call " + fn)
      }
      if (log.some(([,route]) => !["local", "cache"].includes(route))) throw Error("Unexpected KLIB route " + JSON.stringify(log))
      console.log("[idea] KLIB calls resolved locally, no TS queries")
    }
    if (!embeddedFixture && !languageTest && !diagnostics && !store && !collections && !coroutines && !references && !bindings && !overlay && !query && !environments && !jso && !typeSystem && !klib) {
      if (!installed) cpSync(join(demo,"tsconfig.json"),join(project,"tsconfig.json"))
      invoke(process.execPath, [join(project,"node_modules/typescript/bin/tsc"), "--noEmit"], {cwd:project})
      console.log("[idea] standalone package and reverse TS imports passed")
    }
    rmSync(dirname(project), {recursive:true,force:true})
  }
}
