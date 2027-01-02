import { execFile } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { promisify } from "node:util"
import { extract } from "tar"

const run = promisify(execFile)
const read = (path:string) => JSON.parse(readFileSync(path,"utf8"))
export interface RuntimePackage {
  name: string
  version: string
  sha512: string
  files: Record<string,string>
}
export type RuntimeLock = Record<"stdlib" | "coroutines",RuntimePackage>
const lockFile = join(import.meta.dirname,"runtime.lock.json")
// The source checkout builds both packages from their inputs. Distributions
// must only consume the exact runtime files authenticated by the CLI archive.
export const runtimeLock: RuntimeLock | undefined = existsSync(join(import.meta.dirname,"../scripts/prepare-stdlib.mjs"))
  ? undefined : read(lockFile)

const managers = ["npm","pnpm","yarn","bun","deno"] as const
type Manager = typeof managers[number]
const markers: Record<Manager,string[]> = {
  npm:["npm-shrinkwrap.json","package-lock.json"], pnpm:["pnpm-lock.yaml","pnpm-workspace.yaml"],
  yarn:["yarn.lock",".yarnrc.yml"], bun:["bun.lock","bun.lockb"], deno:["deno.lock","deno.json","deno.jsonc"]
}

// A workspace dependency may live beside the app, in a hoisted
// node_modules or in a manager's isolated store. Only consider project
// ancestors, never derive a writable directory from a dependency symlink.
export function workspaceRoots(root:string) {
  const roots:string[]=[]
  const app=resolve(root)
  for (let dir=app; dirname(dir)!==dir; dir=dirname(dir)) {
    if (dir!==app) {
      const manifest=join(dir,"package.json")
      if (existsSync(join(dir,"pnpm-workspace.yaml")) ||
          (existsSync(manifest) && read(manifest).workspaces)) roots.push(dir)
    }
    if (existsSync(join(dir,".git")) || basename(dir)==="node_modules") break
  }
  return roots
}
function manager(value:string):Manager {
  if (!managers.includes(value as Manager)) throw Error("Unsupported package manager. Set KJS_PACKAGE_MANAGER to "+managers.join(", "))
  return value as Manager
}

export function packageManager(root:string, env:NodeJS.ProcessEnv=process.env) {
  const configs = new Map<string,string>()
  let selected = env.KJS_PACKAGE_MANAGER ? manager(env.KJS_PACKAGE_MANAGER) : undefined
  let detected: Manager[] = []
  let declaration: string | undefined
  for (let dir=resolve(root);;dir=dirname(dir)) {
    const pkg=join(dir,"package.json")
    if (existsSync(pkg)) {
      const spec=read(pkg).packageManager
      if (!declaration && typeof spec==="string") declaration=spec
    }
    if (!detected.length) detected=managers.filter(id=>markers[id].some(file=>existsSync(join(dir,file))))
    for (const name of [".npmrc",".yarnrc",".yarnrc.yml","bunfig.toml","pnpm-workspace.yaml"]) {
      if (!configs.has(name) && existsSync(join(dir,name))) configs.set(name,join(dir,name))
    }
    if (dirname(dir)===dir || existsSync(join(dir,".git"))) break
  }
  if (!selected && declaration) selected=manager(declaration.split("@")[0])
  const agent=(env.npm_config_user_agent?.split("/")[0] ??
    (env.npm_execpath && basename(env.npm_execpath).match(/^(npm|pnpm|yarn|bun|deno)(?:[-.]|$)/)?.[1])) as Manager | undefined
  if (!selected && detected.length>1) {
    if (agent && detected.includes(agent)) selected=agent
    else throw Error("Multiple package managers detected. Set package.json packageManager or KJS_PACKAGE_MANAGER.")
  }
  selected ??= detected[0] ?? (agent && managers.includes(agent) ? agent : "npm")
  return {id:selected,configs,declaration:declaration?.startsWith(selected+"@") ? declaration : undefined}
}

// 直接调用 node bin/kjs.mjs 时没有 npm_execpath。Windows 的 npm.cmd
// 不能作为 execFile 的可执行文件，优先复用启动器或 Node 随附的 npm CLI。
export function npmCli() {
  const active=process.env.npm_execpath
  if (active && basename(active)==="npm-cli.js" && existsSync(active)) return active
  if (process.platform==="win32") {
    const bundled=join(dirname(process.execPath),"node_modules/npm/bin/npm-cli.js")
    if (existsSync(bundled)) return bundled
  }
}

async function obtain(root:string, work:string, target:string, spec:RuntimePackage) {
  const {id,configs,declaration}=packageManager(root)
  const label=spec.name+"@"+spec.version
  const env: NodeJS.ProcessEnv = {...process.env, DENO_NO_UPDATE_CHECK:"1", COREPACK_ENABLE_AUTO_PIN:"0"}
  // Use the launching CLI when available, including project-pinned Yarn.
  const cli=id==="npm" ? npmCli() : env.npm_execpath
  const active=cli && (id==="npm" ? /^npm-cli\.js$/ : new RegExp("^"+id+"(?:-[\\d.]+)?\\.[cm]?js$")).test(basename(cli)) && existsSync(cli)
  async function execute(cwd:string,args:string[]) {
    try {
      const {stdout}=await run(active ? process.execPath : id,active ? [cli!,...args] : args,
        {cwd,env,timeout:180000,maxBuffer:4*1024*1024})
      return stdout.trim()
    } catch (e) {
      // CLI output can contain registry tokens or signed tarball URLs.
      const error=e as {code?:string,stderr?:string}
      if (error.code==="ENOENT") throw Error(`Cannot start ${id} for ${label}. Install ${id} or set KJS_PACKAGE_MANAGER and retry kjs setup.`)
      const message=error.stderr ?? ""
      if (/\b(?:E?40[13]|ENEEDAUTH|YN0041|ERR_PNPM_FETCH_40[13])\b|unauthori[zs]ed|forbidden/i.test(message))
        throw Error(`${id} registry authentication failed for ${label}. Check @evil-kt registry credentials and retry kjs setup.`)
      const reason=message.match(/\b(?:EAI_AGAIN|ECONNREFUSED|ENOTFOUND|EINTEGRITY|ETIMEDOUT|[45]\d\d|YN\d{4})\b/)?.[0]
      throw Error(`${id} could not fetch ${label} (${reason ?? "failed"}). Check the manager, registry and credentials. Retry kjs setup.`)
    }
  }
  console.log("[kjs] Fetching "+label+" via "+id)
  if (id==="npm") {
    await execute(root,["pack",label,"--ignore-scripts","--workspaces=false","--loglevel=error","--pack-destination",work])
    const archive=join(work,spec.name.slice(1).replace("/","-")+"-"+spec.version+".tgz")
    await unpack(archive,target,spec)
    return
  }

  // Other managers' pack commands package the current workspace. Let them
  // resolve one dependency in an isolated project instead. No user manifest,
  // lockfile, lifecycle hook, or dependency tree is involved.
  const sandbox=join(work,"project")
  mkdirSync(sandbox)
  writeFileSync(join(sandbox,"package.json"),JSON.stringify({name:"kjs-runtime-fetch",version:"0.0.0",
    private:true,packageManager:declaration,dependencies:{[spec.name]:spec.version}}))
  const link=(name:string)=>{
    const file=configs.get(name)
    if (file) symlinkSync(file,join(sandbox,name))
  }
  link(".npmrc")
  if (id==="pnpm") {
    link("pnpm-workspace.yaml")
    await execute(sandbox,["install","--ignore-scripts","--ignore-pnpmfile","--no-frozen-lockfile",
      "--config.recursive-install=false","--config.manage-package-manager-versions=false","--config.node-linker=hoisted"])
  } else if (id==="yarn") {
    link(".yarnrc")
    link(".yarnrc.yml")
    writeFileSync(join(sandbox,"yarn.lock"),"")
    const classic=(await execute(root,["--version"])).startsWith("1.")
    if (classic && (declaration && !declaration.startsWith("yarn@1.") || configs.has(".yarnrc.yml") && !declaration))
      throw Error("Yarn Classic cannot read the selected modern Yarn registry. Run kjs through the project's Yarn version.")
    if (classic) await execute(sandbox,["install","--no-lockfile","--ignore-scripts","--non-interactive"])
    else {
      Object.assign(env,{YARN_NODE_LINKER:"node-modules",YARN_ENABLE_SCRIPTS:"0",YARN_ENABLE_IMMUTABLE_INSTALLS:"0",YARN_ENABLE_TELEMETRY:"0"})
      await execute(sandbox,["install","--mode=skip-build"])
    }
  } else if (id==="bun") {
    link("bunfig.toml")
    await execute(sandbox,["install","--ignore-scripts","--no-save"])
  } else {
    await execute(sandbox,["install","--no-lock","--node-modules-dir=auto"])
  }
  const dir=realpathSync(join(sandbox,"node_modules",spec.name))
  // Do not rely on the manager's private store layout or keep links into it.
  for (const name of Object.keys(spec.files)) {
    const src=join(dir,name)
    if (!lstatSync(src).isFile() || realpathSync(src)!==src) throw Error("Unexpected file in "+label+" "+name)
    mkdirSync(dirname(join(target,name)),{recursive:true})
    copyFileSync(src,join(target,name))
  }
}

async function unpack(archive:string,target:string,spec:RuntimePackage) {
  if (createHash("sha512").update(readFileSync(archive)).digest("hex")!==spec.sha512)
    throw Error("npm archive integrity mismatch for "+spec.name+"@"+spec.version)
  await extract({cwd:target,strip:1,file:archive,strict:true,
    filter:(path,entry)=>"type" in entry && entry.type==="File" && path.startsWith("package/") && Object.hasOwn(spec.files,path.slice(8))})
}

export function runtimeDir(cache:string,spec:RuntimePackage) {
  return join(cache,"npm",spec.name,spec.version,spec.sha512)
}
const hashes=new Map<string,{stamp:string,sha:string}>()
function valid(file:string,expected:string) {
  const stat=statSync(file,{bigint:true,throwIfNoEntry:false})
  if (!stat?.isFile() || lstatSync(file).isSymbolicLink()) return false
  const hash=()=>createHash("sha256").update(readFileSync(file)).digest("hex")
  if (process.platform==="win32") return hash()===expected
  const stamp=[stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(":")
  let hit=hashes.get(file)
  if (hit?.stamp!==stamp) {
    hit={stamp,sha:hash()}
    hashes.set(file,hit)
  }
  return hit.sha===expected
}

const pending=new Map<string,Promise<string>>()
export async function runtimePackage(cache:string,root:string,spec:RuntimePackage,archive?:string) {
  const dest=runtimeDir(cache,spec)
  const check=(dir:string)=>Object.entries(spec.files).every(([file,hash])=>valid(join(dir,file),hash))
  if (check(dest)) return dest
  const label=spec.name+"@"+spec.version
  if (!archive && (process.env.KJS_OFFLINE==="1" || process.env.npm_config_offline==="true")) throw Error("Missing or invalid cached npm package "+label+(existsSync(dest)?" (integrity check failed)":" (missing)")+". Run kjs setup online.")
  const key=root+"\n"+dest
  const running=pending.get(key)
  if (running) return running
  async function fetchPackage() {
    mkdirSync(dirname(dest),{recursive:true})
    const stage=mkdtempSync(join(dirname(dest),"stage-"))
    const temp=mkdtempSync(join(tmpdir(),"kjs-fetch-"))
    try {
      if (archive) await unpack(archive,stage,spec)
      else await obtain(root,temp,stage,spec)
      if (!check(stage)) throw Error("Runtime file integrity mismatch for "+label)
      const pkg=read(join(stage,"package.json"))
      if (pkg.name!==spec.name || pkg.version!==spec.version) throw Error("Unexpected npm package for "+label)
      if (existsSync(dest) && !check(dest)) {
        const old=dest+"-invalid-"+randomUUID()
        try { renameSync(dest,old) } catch (e) { if (existsSync(dest) && !check(dest)) throw e }
        rmSync(old,{recursive:true,force:true})
      }
      try { renameSync(stage,dest) } catch (e) { if (!check(dest)) throw e }
      return dest
    } finally {
      rmSync(stage,{recursive:true,force:true})
      rmSync(temp,{recursive:true,force:true})
    }
  }
  const result=fetchPackage()
  pending.set(key,result)
  try { return await result } finally { pending.delete(key) }
}

// Package managers may prune extraneous links. Recheck on setup and build,
// including cache hits. Never replace a package or a link owned by the user.
export function linkRuntime(root:string,dir:string,required=true) {
  const modules=join(root,"node_modules")
  const link=join(modules,"@evil-kt/stdlib")
  const receipt=join(modules,".cache/kjs/stdlib-link.json")
  const target=realpathSync(dir)
  const inspect=()=>lstatSync(link,{bigint:true,throwIfNoEntry:false})
  const identity=(stat:NonNullable<ReturnType<typeof inspect>>)=>[stat.dev,stat.ino,stat.ctimeNs].join(":")
  const conflict=()=>{
    if (required) throw Error("Shared runtime conflict at "+link+". Preserving the existing package or link. "+
      "Expected "+target+". Resolve the conflict before running kjs setup.")
  }
  mkdirSync(dirname(link),{recursive:true})
  for (let attempt=0;attempt<3;attempt++) {
    const current=inspect()
    if (current) {
      if (!current.isSymbolicLink()) return conflict()
      const previous=readlinkSync(link)
      if (previous===target || (existsSync(link) && realpathSync(link)===target)) return
      let record
      try { record=read(receipt) } catch { return conflict() }
      if (record?.target!==previous || record.id!==identity(current)) return conflict()
      // Bound cleanup to the exact link last created by kjs, even when the
      // old cache has been removed or an external tool replaced the link.
      const latest=inspect()
      if (!latest || identity(latest)!==record.id) continue
      unlinkSync(link)
    }
    // Windows 目录联接使用绝对路径，无需开启开发者模式或提升权限。
    try { symlinkSync(target,link,process.platform==="win32" ? "junction" : "dir") }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code==="EEXIST") continue
      throw error
    }
    const created=inspect()
    if (!created?.isSymbolicLink() || readlinkSync(link)!==target) continue
    mkdirSync(dirname(receipt),{recursive:true})
    const temp=receipt+"."+randomUUID()
    try {
      writeFileSync(temp,JSON.stringify({target,id:identity(created)}),{flag:"wx"})
      renameSync(temp,receipt)
    } finally {rmSync(temp,{force:true})}
    return
  }
  throw Error("Concurrent changes to "+link+". Retry kjs setup.")
}
