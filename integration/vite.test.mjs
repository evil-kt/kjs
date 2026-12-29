import { linkedOutput } from "./linked-output.mjs"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"

const repo = resolve(import.meta.dirname, "..")
const npm = process.env.npm_execpath
function command(args, cwd, env = process.env, fail = false) {
  const result = spawnSync(npm ? process.execPath : "npm", npm ? [npm,...args] : args, { cwd, env, encoding: "utf8" })
  if (result.error) throw result.error
  const log = result.stdout + result.stderr
  assert.equal(result.status === 0, !fail, log)
  return log
}

test("packed CLI builds a detached KVUE app with no system JVM or Gradle", t => {
  const home = mkdtempSync(join(tmpdir(), "kjs detached-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const app = join(home, "app")
  const bin = join(home, "guard")
  mkdirSync(app)
  mkdirSync(bin)
  for (const cmd of ["javac", "gradle", "gradlew", "mvn", "webpack", "webpack-cli"]) {
    writeFileSync(join(bin, cmd), '#!/bin/sh\necho "$0" >> "$HOME/forbidden"\nexit 97\n', { mode: 0o755 })
  }
  // An incompatible local JVM may be probed, but must never compile or run KSP.
  writeFileSync(join(bin,"java"),`#!/bin/sh
if [ "$#" = 1 ] && [ "$1" = -version ]; then
  echo 'openjdk version "17.0.10"' > "$HOME/probed"
  echo 'openjdk version "17.0.10"' >&2
  exit 0
fi
echo "$0" >> "$HOME/forbidden"
exit 97
`,{mode:0o755})
  command(["pack", "--offline", "--pack-destination", home], repo)
  const tar = readdirSync(home).find(file => file.endsWith(".tgz"))
  const sample = join(repo, "examples/kvue-vite")
  for (const path of ["index.html", "src", "vendor", "kotlin.json", "tsconfig.json", "vite.config.ts"]) {
    cpSync(join(sample, path), join(app, path), { recursive: true })
  }
  const pkg = JSON.parse(readFileSync(join(sample, "package.json"), "utf8"))
  pkg.devDependencies["@evil-kt/kjs"] = "file:../" + tar
  writeFileSync(join(app, "package.json"), JSON.stringify(pkg, null, 2))
  const cold = process.env.KJS_COLD === "1"
  const env = {
    ...process.env, HOME: home, JAVA_HOME: bin, KVUE_HOME: join(home, "no-kvue"),
    GRADLE_USER_HOME: join(home, ".gradle"), MAVEN_USER_HOME: join(home, ".m2"),
    PATH: bin + ":" + process.env.PATH,
    npm_config_cache: process.env.npm_config_cache || join(homedir(), ".npm"),
    KJS_CACHE: cold ? join(home, "new-cache") :
      process.env.KJS_CACHE || join(homedir(), ".cache/kjs/v1"),
    KJS_OFFLINE: cold ? "0" : process.env.KJS_OFFLINE ?? "0",
  }
  command(["install", "--ignore-scripts", "--no-audit", "--no-fund", ...(env.KJS_OFFLINE === "1" ? ["--offline"] : [])], app, env)
  const lock = JSON.parse(readFileSync(join(app, "package-lock.json"), "utf8"))
  assert.ok(!Object.keys(lock.packages).some(p => /node_modules\/(webpack|webpack-cli|gradle)$/.test(p)))
  assert.equal(lock.packages["node_modules/@evil-kt/kjs"].link, undefined)
  const name = "@icecreamqaq/kvue"
  assert.ok(lock.packages["node_modules/" + name].integrity.startsWith("sha512-"))
  const [resolved] = JSON.parse(command(["exec", "--offline", "--", "kjs", "deps"], app, env))
  assert.equal(resolved.name, name)
  assert.equal(resolved.libraries.length, 3)
  assert.deepEqual(resolved.processors.flatMap(f => f.providers), ["com.IceCreamQAQ.KVUE.ksp.ComponentProcessorProvider"])
  assert.deepEqual(resolved.compilerPlugins.flatMap(f => f.providers), ["com.IceCreamQAQ.KVUE.compiler.KvueCompilerPluginRegistrar"])
  for (const f of [...resolved.libraries, ...resolved.processors, ...resolved.compilerPlugins]) {
    assert.ok(f.path.includes("/node_modules/" + name + "/"))
  }
  // Only the final JS bundler can know whether the UI imports this export.
  writeFileSync(join(app,"src/Unused.kt"),'package shelf\nfun unusedTitle() = "KJS_UNUSED_SHELF_SENTINEL"\n')
  const build = command(["run", "build"], app, env)
  console.log(build)
  if (cold) assert.match(build, /Fetching zulu/)
  assert.match(build, /6 KSP/)
  const current = join(app, ".kjs/current")
  assert.ok(existsSync(join(current, "generated/shelf/ShelfKVueGenerated.kt")))
  const esm = linkedOutput(join(current, "shelf.mjs"))
  const manifest=JSON.parse(readFileSync(join(current,"kt-modules.json"),"utf8"))
  assert.equal(manifest["src/App.kt"],"kotlin_shelf/shelf/App.export.mjs")
  assert.match(readFileSync(join(current,"kotlin_shelf/shelf/Unused.mjs"),"utf8"),/KJS_UNUSED_SHELF_SENTINEL/)
  assert.match(esm,/@evil-kt\/stdlib\/per-file/)
  assert.ok(!existsSync(join(current,"kotlin-kotlin-stdlib")))
  assert.ok(!existsSync(join(current,"kotlin-kotlin-stdlib.mjs")))
  assert.match(esm, /virtual:kjs-api/)
  // IR plugin rewrites vModel into a getter and a write-back callback.
  assert.match(esm, /Shelf\$_get_keyword__\w+\(kvueReceiver\)/)
  assert.match(esm, /ProgressEditor\$_set_draft__\w+\(\$kvueReceiver/)
  assert.doesNotMatch(esm, /__kjs|__hmrId|kjsText/)
  assert.doesNotMatch(linkedOutput(join(current, "shelf.d.mts")), /__kjs/)
  const assets = join(app, "dist/assets")
  const js = readdirSync(assets).filter(x => x.endsWith(".js")).map(x => readFileSync(join(assets, x), "utf8")).join("")
  assert.ok(js.length > 1000)
  assert.doesNotMatch(js, /virtual:kjs-api|__webpack_require__|IrLinkageError|__kjs|kjsText|KJS_UNUSED_SHELF_SENTINEL/)
  env.KJS_OFFLINE = "1"
  assert.match(command(["run", "check"], app, env), /cache hit/)
  const entry = join(app, "src/main.ts")
  const source = readFileSync(entry, "utf8")
  appendFileSync(entry, '\nimport { percentage } from "virtual:kotlin"\npercentage("wrong", 42)\n')
  assert.match(command(["run", "check"], app, env, true), /TS2345/)
  assert.equal(linkedOutput(join(current, "shelf.mjs")), esm)
  writeFileSync(entry, source)
  assert.equal(existsSync(join(home, "forbidden")), false)
  assert.ok(existsSync(join(home, "probed")))
  assert.equal(existsSync(env.GRADLE_USER_HOME), false)
  assert.equal(existsSync(env.MAVEN_USER_HOME), false)
})
