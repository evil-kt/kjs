import { createHash } from "node:crypto"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, delimiter, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { compilePlugin } from "../lib/kotlin.js"
import { provision } from "../lib/toolchain.js"
import { requireRuntime } from "../lib/packages.js"

const driver = ["KlibWorker.kt", "Contract.kt"].map(f => fileURLToPath(new URL("../compiler/dev/" + f, import.meta.url)))
const sha = data => createHash("sha256").update(data).digest("hex")
const digest = file => sha(readFileSync(file))
const key = parts => sha(JSON.stringify(parts))
const safeId = /^[a-zA-Z][a-zA-Z0-9_-]*$/

async function prepareWorker(root, tools, identity) {
  const dir = join(root, "worker-" + identity.slice(0, 24))
  if (!existsSync(join(dir, "dev/kjs/dev/KlibWorkerKt.class"))) {
    const stage = mkdtempSync(join(root, "driver-"))
    try {
      await compilePlugin(driver, stage, tools)
      renameSync(stage, dir)
    } finally { rmSync(stage, { force: true, recursive: true }) }
  }
  return dir
}

function worker(tools, dir, processors) {
  const child = spawn(tools.java, ["--enable-native-access=ALL-UNNAMED", "-Xmx4g", "-XX:ActiveProcessorCount=" + processors,
    "-cp", [...tools.compiler, dir].join(delimiter), "dev.kjs.dev.KlibWorkerKt"], { windowsHide: true, stdio: "pipe" })
  const exit = once(child, "close").catch(() => {})
  let stderr = ""
  child.stderr.on("data", bytes => { stderr = (stderr + bytes).slice(-8192) })
  child.stdin.on("error", e => { stderr += e.message })
  const responses = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  return {
    async build(file, files, args) {
      child.stdin.write(Buffer.from([file, files.length, ...args, ...files].join("\0")).toString("base64") + "\n")
      for (;;) {
        const { value, done } = await responses.next()
        if (done) throw Error("Kotlin 编译进程退出 " + stderr)
        if (!value.startsWith("KLIB\t")) continue
        const [, abi, log] = value.split("\t")
        const messages = Buffer.from(log, "base64").toString("utf8")
        if (!/^[a-f0-9]{64}$/.test(abi)) throw Error(messages || "未返回编译指纹")
        if (messages.trim()) console.warn(messages.trim())
        return abi
      }
    },
    async close() {
      child.stdin.end()
      const timer = setTimeout(() => child.kill(), 3000)
      await exit.finally(() => clearTimeout(timer))
    },
  }
}

// 仅接受纯 Kotlin 浏览器 KLIB。包含 FIR 插件、KSP、TypeScript 绑定、额外库或友元的环境继续使用普通编译入口。
export async function buildKlibs({ root, modules, targets, java, runtime = "auto", workers = 2, processors = 4, force = false }) {
  if (![1, 2].includes(workers) || !Number.isInteger(processors) || processors < workers) throw Error("无效的编译进程预算")
  const byId = new Map(), plans = new Map()
  for (const m of modules) {
    if (!safeId.test(m.name) || byId.has(m.name)) throw Error("重复或无效的模块名 " + m.name)
    byId.set(m.name, m)
  }
  function visit(id, stack = []) {
    if (plans.has(id)) return plans.get(id)
    if (stack.includes(id)) throw Error("循环依赖 " + [...stack, id].join(" -> "))
    const m = byId.get(id)
    if (!m || !m.files?.length || Object.keys(m).some(k => !["name","files","common","dependsOn"].includes(k))) {
      throw Error("无效的纯 Kotlin 模块 " + id)
    }
    const deps = new Set()
    for (const dep of m.dependsOn ?? []) {
      for (const other of visit(dep, [...stack,id]).deps) deps.add(other)
      deps.add(dep)
    }
    const plan = { ...m, deps: [...deps], output: join(root, "modules", id, "current", id + ".klib") }
    plans.set(id, plan)
    return plan
  }
  targets.forEach(id => visit(id))
  mkdirSync(root, { recursive: true })
  // 按缓存所在卷的实际大小写规则判定冲突，在任何任务写入 KLIB 前完成检查。
  const owners = new Map()
  for (const {name, output} of plans.values()) {
    const dir = dirname(output)
    mkdirSync(dir, { recursive: true })
    const {dev, ino} = statSync(dir, { bigint: true })
    const id = dev + ":" + ino
    if (owners.has(id)) throw Error("模块输出目录冲突 " + owners.get(id) + " / " + name)
    owners.set(id, name)
  }
  const tools = await provision({ java, runtime, platforms: ["kotlin", "dom"], projection: false })
  if (tools.kotlinVersion !== "2.5.0") throw Error("需要 Kotlin 2.5.0")
  const identity = key([tools.java, tools.stdlibAbi, ...[import.meta.filename, ...driver, ...tools.compiler, tools.stdlib, ...tools.libraries].map(digest)])
  let prepared
  const states = new Map(), pool = [], idle = []
  const compile = async plan => {
    const start = performance.now()
    const { name, output, deps, files, common = [] } = plan
    const statePath = output + ".json"
    const hashes = files.map(f => [resolve(f), digest(f)])
    const input = key([identity, name, hashes, common, deps.map(id => [id, states.get(id).abi])])
    let previous
    try { previous = JSON.parse(readFileSync(statePath, "utf8")) } catch (e) {
      if (e.code !== "ENOENT" && !(e instanceof SyntaxError)) throw e
    }
    if (!force && previous?.input === input && previous.check === key([input,previous.abi,previous.hash]) &&
        existsSync(output) && previous.hash === digest(output)) {
      states.set(name,previous)
      console.log("[kjs] " + name + " KLIB cache hit")
      return
    }
    const staging = mkdtempSync(join(root,"klib-"))
    try {
      const proc = idle.pop() ?? worker(tools, await (prepared ??= prepareWorker(root, tools, identity)), Math.floor(processors/workers))
      if (!pool.includes(proc)) pool.push(proc)
      const file = join(staging, name + ".klib")
      const abi = await proc.build(file, files, [
        "-libraries", [tools.stdlib, ...tools.libraries, ...deps.map(id => plans.get(id).output)].join(delimiter),
        "-target","es2015","-module-kind","es",
        ...(common.length ? ["-Xmulti-platform","-Xexpect-actual-classes","-Xcommon-sources="+common.join(",")] : []),
        "-ir-output-name", name, "-ir-output-dir", staging,
      ])
      if (hashes.some(([path,hash]) => digest(path) !== hash)) throw Error("编译过程中源文件变更 " + name)
      requireRuntime(file, tools.stdlibAbi, false)
      const hash = digest(file)
      const state = { input, abi, hash, check: key([input,abi,hash]) }
      writeFileSync(file + ".json", JSON.stringify(state))
      renameSync(file, output)
      renameSync(file + ".json", statePath)
      states.set(name,state)
      idle.push(proc)
      console.log("[kjs] " + name + " built " + files.length + " files " + Math.round(performance.now()-start) + "ms")
    } finally { rmSync(staging,{ recursive:true,force:true,maxRetries:3 }) }
  }
  const pending = [...plans.values()]
  const running = new Set()
  try {
    while (pending.length || running.size) {
      const i = pending.findIndex(p => p.deps.every(id => states.has(id)))
      if (i >= 0 && running.size < workers) {
        const promise = compile(pending.splice(i,1)[0])
        running.add(promise)
        promise.then(() => running.delete(promise), () => {})
      } else if (running.size) await Promise.race(running)
      else throw Error("没有可调度的模块")
    }
    return states
  } finally {
    await Promise.allSettled(running)
    await Promise.all(pool.map(p => p.close()))
  }
}
