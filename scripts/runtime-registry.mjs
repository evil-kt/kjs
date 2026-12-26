// The release tests run the real package managers against these exact tarballs.
// Keep the HTTP server responsive while the test process runs CLI commands.
import { createHash } from "node:crypto"
import { appendFileSync, mkdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { once } from "node:events"
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import { extract } from "tar"
import { runtimeVersions } from "../lib/toolchain.js"

export async function fixtureRegistry(dir,auth=false) {
  const log=join(dir,"requests.log")
  const server=new Worker(new URL(import.meta.url),{workerData:{dir,log,auth},execArgv:[]})
  try {
    const [url]=await once(server,"message")
    return {url,close:()=>server.terminate(),requests:()=>{
      try {return readFileSync(log,"utf8").trim().split("\n")}
      catch (error) {if (error.code==="ENOENT") return [];throw error}
    }}
  } catch(error) {await server.terminate();throw error}
}

if (!isMainThread) {
  const root=resolve(import.meta.dirname,"..")
  const routes=new Map()
  const server=createServer((req,res)=>{
    const key=decodeURIComponent(new URL(req.url,"http://localhost").pathname)
    appendFileSync(workerData.log,key+"\n")
    if (workerData.auth && req.headers.authorization!=="Bearer kjs-fixture-token") {
      res.writeHead(401);res.end("{}");return
    }
    const body=routes.get(key)
    if (!body) {res.writeHead(404);res.end("{}");return}
    res.writeHead(200,{"content-type":Buffer.isBuffer(body)?"application/octet-stream":"application/json",
      "content-length":Buffer.byteLength(body)})
    res.end(body)
  })
  server.listen(0,"127.0.0.1")
  await once(server,"listening")
  const url="http://127.0.0.1:"+server.address().port+"/mirror/"
  for (const [kind,version] of Object.entries(runtimeVersions)) {
    const name="@evil-kt/"+kind
    const filename="evil-kt-"+kind+"-"+version+".tgz"
    const file=join(root,"release/npm",filename)
    const bytes=readFileSync(file)
    const cwd=join(workerData.dir,kind)
    mkdirSync(cwd,{recursive:true})
    await extract({file,cwd,strip:1,strict:true,filter:path=>path==="package/package.json"})
    const pkg=JSON.parse(readFileSync(join(cwd,"package.json")))
    const tarball=name+"/-/"+filename
    pkg.dist={tarball:url+tarball,shasum:createHash("sha1").update(bytes).digest("hex"),
      integrity:"sha512-"+createHash("sha512").update(bytes).digest("base64")}
    routes.set("/mirror/"+name,JSON.stringify({name,"dist-tags":{latest:version},versions:{[version]:pkg},
      time:{[version]:"2025-01-01T00:00:00.000Z"}}))
    routes.set("/mirror/"+name+"/"+version,JSON.stringify(pkg))
    routes.set("/mirror/"+tarball,bytes)
  }
  parentPort.postMessage(url)
}
