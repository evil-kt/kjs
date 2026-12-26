// Compare two local, trusted CLI and stdlib archive pairs. All installs and
// builds use throwaway copies of the same shelf, never the checked-out app.
import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {createHash} from "node:crypto"
import {cpSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join,relative,resolve} from "node:path"
import {gzipSync} from "node:zlib"
import {stageShelf} from "../../scripts/shelf-project.mjs"

const repo=resolve(import.meta.dirname,"../..")
const json=file=>JSON.parse(readFileSync(file,"utf8"))
const hash=value=>createHash("sha256").update(value).digest("hex")
const [oldCli,oldStdlib]=process.argv.slice(2)
if (!oldCli || !oldStdlib) throw Error("Supply the previous CLI and its matching stdlib npm archives")
const cliVersion=json(join(repo,"package.json")).version
const runtime=json(join(repo,"packages/stdlib/package.json"))
const filename="evil-kt-stdlib-"+runtime.version+".tgz"
const pairs=[
  [resolve(oldCli),resolve(oldStdlib)],
  [join(repo,"release","evil-kt-kjs-"+cliVersion+".tgz"),join(repo,"release",filename)]
]
const rows=[]
for (const mode of ["inline","shared","files"]) {
  let baseline
  for (const [cli,stdlib] of pairs) {
    const root=mkdtempSync(join(tmpdir(),"kjs shelf size-"))
    try {
      stageShelf(root,mode!=="inline",mode==="files")
      const manifest=join(root,"package.json")
      const pkg=json(manifest)
      cpSync(cli,join(root,"vendor/kjs.tgz"))
      pkg.devDependencies["@evil-kt/kjs"]="file:./vendor/kjs.tgz"
      if (mode!=="inline") cpSync(stdlib,join(root,"vendor",filename))
      writeFileSync(manifest,JSON.stringify(pkg,null,2))
      const npm=(...args)=>execFileSync("npm",args,{cwd:root,env:{...process.env,NODE_PATH:""},encoding:"utf8"})
      npm("install","--ignore-scripts","--no-audit","--no-fund",...(process.env.KJS_OFFLINE==="1"?["--offline"]:[]))
      const lock=json(join(root,"package-lock.json")).packages
      const libs=Object.entries(lock).filter(([name])=>name && !["node_modules/@evil-kt/kjs","node_modules/"+runtime.name].includes(name))
        .map(([name,p])=>[name,p.version,p.integrity])
      const files=readdirSync(join(root,"src"),{recursive:true,withFileTypes:true})
        .filter(f=>f.isFile()).map(f=>relative(root,join(f.parentPath,f.name)))
      const inputs=[...files,"kotlin.json","tsconfig.json","index.html","vite.config.ts"].sort()
        .map(name=>[name,hash(readFileSync(join(root,name)))])
      const control=hash(JSON.stringify([libs,inputs]))
      if (baseline) assert.equal(control,baseline,"Source, configuration or third-party dependencies changed")
      baseline=control
      assert.match(npm("run","build"),/6 KSP/)
      const assets=join(root,"dist/assets")
      const chunks=readdirSync(assets).filter(n=>n.endsWith(".js")).map(n=>readFileSync(join(assets,n)))
      assert(chunks.length)
      for (const chunk of chunks) assert(!/IrLinkageError|__webpack_require__|virtual:kjs-api/.test(chunk.toString()))
      rows.push({mode,cli:lock["node_modules/@evil-kt/kjs"].version,js:chunks.length,
        raw:chunks.reduce((sum,c)=>sum+c.length,0),gzip:chunks.reduce((sum,c)=>sum+gzipSync(c).length,0),
        inputs:control})
    } finally {rmSync(root,{recursive:true,force:true})}
  }
}
mkdirSync(join(repo,".kjs"),{recursive:true})
writeFileSync(join(repo,".kjs/collection-size.json"),JSON.stringify(rows,null,2)+"\n")
console.table(rows)

