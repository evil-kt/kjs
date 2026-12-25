import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { create, extract } from "tar"
import { nativeFile, nativeKey } from "../lib/native-stdlib.js"

const root = resolve(import.meta.dirname, "..")
const examples = join(root, "examples/klib")
const manifest = cwd => JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"))
const stdlib = manifest(join(root,"packages/stdlib"))
const runtimeFile = "evil-kt-stdlib-" + stdlib.version + ".tgz"
const write = (cwd, value) => writeFileSync(join(cwd, "package.json"), JSON.stringify(value, null, 2) + "\n")
const install = ["install", "--no-fund", "--no-audit", "--ignore-scripts"]
const npm = (cwd, ...args) => execFileSync("npm", args, { cwd, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })
const copy = (from, to, files) => {
  for (const file of files) cpSync(join(from, file), join(to, file), { recursive: true })
}

// Each producer gets a fresh installation of the packed tool and its own
// compiler process. Its whole directory is gone before the next build begins.
function packLibrary(name, vendor, tool) {
  const cwd = mkdtempSync(join(tmpdir(), "kjs-producer-" + name + "-"))
  try {
    copy(join(examples, name), cwd, ["package.json", "kotlin.json", "src"])
    // KLIB IR stores source paths. Do not publish the producer's temp path.
    const configFile = join(cwd, "kotlin.json")
    const config = JSON.parse(readFileSync(configFile, "utf8"))
    const options = config.compilerOptions ??= {}
    options.freeCompilerArgs = [...(options.freeCompilerArgs ?? []), "-Xklib-relative-path-base=" + realpathSync(cwd)]
    writeFileSync(configFile, JSON.stringify(config))
    const pkg = manifest(cwd)
    pkg.devDependencies.kjs = "file:" + tool
    pkg.devDependencies[stdlib.name] = "file:" + join(vendor,runtimeFile)
    write(cwd, pkg)
    npm(cwd, ...install, "--package-lock=false")
    // Both archives are installed together only on the producer side.
    const embedded = join(cwd,"node_modules/kjs/compiler/stdlib/dist",nativeKey,nativeFile)
    const shared = join(cwd,"node_modules",stdlib.name,stdlib.kjsStdlib.klib)
    assert.ok(readFileSync(embedded).equals(readFileSync(shared)), "embedded and shared KLIBs must match")
    execFileSync(process.execPath, ["node_modules/kjs/bin/kjs.mjs", "compile"], { cwd, stdio: "inherit" })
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

export function stageConsumer(project, { reference = false } = {}) {
  const vendor = join(project, "vendor")
  mkdirSync(vendor, { recursive: true })
  // This harness already built the CLI, so it skips npm's prepack script.
  // Stage the same inline KLIB even on the first pack from a clean checkout.
  execFileSync(process.execPath,[join(root,"scripts/prepare-stdlib.mjs")],{cwd:root,stdio:"inherit"})
  const tool = join(vendor, npm(root, "pack", "--silent", "--ignore-scripts", "--pack-destination", vendor).trim())
  execFileSync(process.execPath,[join(root,"packages/stdlib/pack.mjs"),vendor,...(reference?["--reference"]:[])],{cwd:root,stdio:"inherit"})
  for (const name of ["records", "lookup"]) packLibrary(name, vendor, tool)
  copy(join(examples, "consumer"), project, ["package.json", "kotlin.json", "src", "run.mjs", "README.md", ".gitignore"])
  const pkg = manifest(project)
  pkg.devDependencies.kjs = "file:./vendor/" + basename(tool)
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
    const file = basename(path)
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
  const declarations = readdirSync(project, { recursive:true, withFileTypes:true })
    .filter(entry => entry.isFile() && /\.d\.[cm]?ts$/.test(entry.name))
  assert.ok(declarations.some(entry => entry.name === "lib.es5.d.ts"))
  for (const [i,entry] of declarations.entries()) {
    renameSync(join(entry.parentPath,entry.name), join(hidden,String(i)))
  }
  assert.ok(!readdirSync(project,{ recursive:true }).some(path => /\.d\.[cm]?ts$/.test(path)))
  console.log("[klib] excluded", declarations.length, "TS declaration files")
}

async function run(mode) {
  if (!["pack", "demo", "typescript"].includes(mode)) throw Error("Expected pack, demo or typescript")
  const dir = mkdtempSync(join(tmpdir(), "kjs-klib-"))
  const project = join(dir, "klib-consumer")
  try {
    const { vendor, tool } = stageConsumer(project)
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
