import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { create, extract } from "tar"
import { cacheRoot, runtimeVersions } from "../lib/toolchain.js"
import { runtimeDir } from "../lib/runtime-packages.js"

const root = resolve(import.meta.dirname, "..")
const examples = join(root, "examples/klib")
const manifest = cwd => JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"))
const stdlib = manifest(join(root,"packages/stdlib"))
const runtimeFile = "evil-kt-stdlib-" + runtimeVersions.stdlib + ".tgz"
const write = (cwd, value) => writeFileSync(join(cwd, "package.json"), JSON.stringify(value, null, 2) + "\n")
const install = ["install", "--no-fund", "--no-audit", "--ignore-scripts"]
const npm = (cwd, ...args) => execFileSync("npm", args, { cwd, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })
const copy = (from, to, files) => {
  for (const file of files) cpSync(join(from, file), join(to, file), { recursive: true })
}

// Each producer gets a fresh installation of the packed tool and its own
// compiler process. Its whole directory is gone before the next build begins.
function packLibrary(name, vendor, tool, standaloneRuntime) {
  const cwd = mkdtempSync(join(tmpdir(), "kjs-producer-" + name + "-"))
  try {
    copy(join(examples, name), cwd, ["package.json", "kotlin.json", "src"])
    // KLIB IR stores source paths. Do not publish the producer's temp path.
    const configFile = join(cwd, "kotlin.json")
    const config = JSON.parse(readFileSync(configFile, "utf8"))
    const options = config.compilerOptions ??= {}
    options.freeCompilerArgs = [...(options.freeCompilerArgs ?? []), "-Xklib-relative-path-base=" + realpathSync(cwd)]
    const pkg = manifest(cwd)
    pkg.devDependencies["@evil-kt/kjs"] = "file:" + tool
    // Both the managed consumer and standalone TS fixture resolve the
    // exact runtime release pinned by the producing toolchain.
    const owner = {name:stdlib.name,version:runtimeVersions.stdlib}
    if (standaloneRuntime) {
      pkg.devDependencies[owner.name] = "file:" + join(vendor,runtimeFile)
    }
    pkg.peerDependencies = { [owner.name]:owner.version }
    pkg.peerDependenciesMeta = { [owner.name]:{optional:true} }
    writeFileSync(configFile, JSON.stringify(config))
    write(cwd, pkg)
    npm(cwd, ...install, "--package-lock=false")
    if (standaloneRuntime) {
      const lock=JSON.parse(readFileSync(join(cwd,"node_modules/@evil-kt/kjs/lib/runtime.lock.json")))
      const shared=join(cwd,"node_modules",stdlib.name,stdlib.kjsStdlib.klib)
      assert.equal(createHash("sha256").update(readFileSync(shared)).digest("hex"),lock.stdlib.files["dist/kotlin-stdlib-js.klib"])
    } else assert.ok(!existsSync(join(cwd,"node_modules",stdlib.name)))
    execFileSync(process.execPath, ["node_modules/@evil-kt/kjs/bin/kjs.mjs", "compile"], { cwd, stdio: "inherit" })
    const path = "dist/" + name + ".klib"
    const hash = createHash("sha256").update(readFileSync(join(cwd, path))).digest("hex")
    pkg.kjs.integrity = { [path]: hash }
    delete pkg.devDependencies
    delete pkg.scripts
    write(cwd, pkg)
    const [packed] = JSON.parse(npm(cwd, "pack", "--json", "--ignore-scripts", "--pack-destination", vendor))
    assert.deepEqual(packed.files.map(f => f.path).sort(), [...pkg.files, "package.json"].sort())
    console.log("[klib]", packed.filename, packed.files.map(f => f.path).join(", "))
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

export function stageConsumer(project, { reference = false, standaloneRuntime = reference } = {}) {
  const vendor = join(project, "vendor")
  mkdirSync(vendor, { recursive: true })
  // This harness already built the CLI, so it skips npm's prepack script.
  // Pin the same registry artifacts as the published CLI and prime the local cache.
  const candidate=process.env.KJS_TEST_CLI_ARCHIVE
  if (!candidate) execFileSync(process.execPath,[join(root,"scripts/runtime-release.mjs")],{cwd:root,stdio:"inherit"})
  const tool = join(vendor, candidate ? basename(candidate) : npm(root, "pack", "--silent", "--ignore-scripts", "--pack-destination", vendor).trim())
  if (candidate) {
    cpSync(candidate,tool)
    console.log("[klib] candidate sha256",createHash("sha256").update(readFileSync(tool)).digest("hex"))
  }
  if (standaloneRuntime) {
    const lock=JSON.parse(candidate ? execFileSync("tar",["-xOf",tool,"package/lib/runtime.lock.json"]) :
      readFileSync(join(root,"lib/runtime.lock.json")))
    const spec=lock.stdlib
    if (candidate) cpSync(resolve(candidate,"..",runtimeFile),join(vendor,runtimeFile))
    else npm(runtimeDir(cacheRoot,spec),"pack","--silent","--ignore-scripts","--pack-destination",vendor)
    assert.equal(createHash("sha512").update(readFileSync(join(vendor,runtimeFile))).digest("hex"),spec.sha512)
    if (reference) execFileSync(process.execPath,[join(root,"packages/stdlib/pack.mjs"),vendor,"--reference"],{cwd:root,stdio:"inherit"})
  }
  for (const name of ["records", "lookup"]) packLibrary(name, vendor, tool, standaloneRuntime)
  copy(join(examples, "consumer"), project, ["package.json", "kotlin.json", "src", "run.mjs", "README.md", ".gitignore"])
  const pkg = manifest(project)
  pkg.devDependencies["@evil-kt/kjs"] = "file:./vendor/" + basename(tool)
  write(project, pkg)
  npm(project, ...install, "--package-lock-only")
  return { vendor, tool }
}

export function installConsumer(project) {
  npm(project, "ci", "--ignore-scripts", "--no-fund", "--no-audit")
}

export function stageTypeScript(project, vendor, { vite = false } = {}) {
  copy(join(examples,"typescript"), project, ["src", "tsconfig.json", "package.json", "README.md", ".gitignore"])
  const pkg = manifest(project)
  if (vite) {
    const inputs = join(examples,"vite")
    copy(inputs,project,["README.md","bench.mjs"])
    cpSync(join(inputs,"compare.ts"),join(project,"src/compare.ts"))
    pkg.name = "stdlib-vite"
    pkg.devDependencies.vite = manifest(root).dependencies.vite
    pkg.scripts.bench = "node bench.mjs"
  }
  for (const [name, path] of Object.entries(pkg.dependencies)) {
    const file = name===stdlib.name ? runtimeFile : basename(path)
    mkdirSync(join(project,"vendor"), { recursive:true })
    cpSync(join(vendor,file), join(project,"vendor",file))
    pkg.dependencies[name] = "file:./vendor/" + file
  }
  write(project,pkg)
  npm(project,...install,"--package-lock-only")
}

// Keep edits when reopening the demo. A new kjs version has its own sample.
export async function interactiveConsumer(work) {
  const project = join(work, "consumer-" + manifest(root).version)
  if (existsSync(join(project, "kotlin.json"))) return project
  const temp = mkdtempSync(join(work,"prepare-"))
  try {
    stageConsumer(temp)
    installConsumer(temp)
    renameSync(temp,project)
    return project
  } finally { rmSync(temp, {recursive:true,force:true}) }
}

// Only for temporary npm ci installations created by the test harnesses.
// Even TypeScript's own built-in lib declarations must be unreachable.
export function isolateTestConsumer(project, scratch) {
  const hidden = mkdtempSync(join(scratch, "excluded-"))
  for (const name of ["records","lookup"]) {
    renameSync(join(project,"node_modules/@kjs-example",name,"dist",name+".mjs"),join(hidden,name+".mjs"))
  }
  // Never traverse links into the shared runtime cache while removing
  // declarations from the disposable consumer.
  function localDeclarations(dir) {
    return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>
      entry.isDirectory() ? localDeclarations(join(dir,entry.name)) :
        entry.isFile() && /\.d\.[cm]?ts$/.test(entry.name) ? [entry] : [])
  }
  const declarations = localDeclarations(project)
  assert.ok(declarations.some(entry => entry.name === "lib.es5.d.ts"))
  for (const [i,entry] of declarations.entries()) {
    renameSync(join(entry.parentPath,entry.name), join(hidden,String(i)))
  }
  assert.equal(localDeclarations(project).length,0)
  console.log("[klib] excluded", declarations.length, "TS declaration files")
}

async function run(mode) {
  if (!["pack", "demo", "typescript"].includes(mode)) throw Error("Expected pack, demo or typescript")
  const dir = mkdtempSync(join(tmpdir(), "kjs-klib-"))
  const project = join(dir, "klib-consumer")
  try {
    const { vendor, tool } = stageConsumer(project,{standaloneRuntime:mode!=="demo"})
    const ts = join(dir,"typescript-consumer")
    if (mode !== "demo") stageTypeScript(ts, vendor)
    if (mode === "pack") {
      const release = join(root, "release")
      mkdirSync(release, { recursive: true })
      cpSync(tool, join(release, basename(tool)))
      cpSync(join(vendor,runtimeFile),join(release,runtimeFile))
      cpSync(join(vendor,runtimeFile),join(examples,"consumer/vendor",runtimeFile))
      const declarations = join(release,"declarations")
      mkdirSync(declarations, { recursive:true })
      await extract({file:join(vendor,runtimeFile), cwd:declarations, strip:2, filter:path=>path.endsWith(".d.mts")})
      for (const dep of Object.values(manifest(project).dependencies)) {
        const file = join(vendor,basename(dep))
        cpSync(file, join(examples, "consumer/vendor", basename(dep)))
        await extract({file, cwd:declarations, strip:2, filter:path=>path.endsWith(".d.mts")})
      }
      const file = join(release, "klib-starter.tar.gz")
      await create({ cwd: dir, file, gzip: true, portable: true, filter:path=>basename(path)!==runtimeFile }, [basename(project)])
      console.log("[klib]", file)
      const tsFile = join(release, "typescript-consumer.tar.gz")
      await create({ cwd:dir, file:tsFile, gzip:true, portable:true }, [basename(ts)])
      console.log("[typescript]",tsFile)
    } else {
      const cwd = mode === "typescript" ? ts : project
      installConsumer(cwd)
      if (mode === "typescript") console.log(npm(cwd, "ls", stdlib.name).trim())
      execFileSync("npm", ["run", "demo"], { cwd, stdio: "inherit" })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run(process.argv[2])
