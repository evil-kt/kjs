import { createHash, randomUUID } from "node:crypto"
import { createServer, createConnection } from "node:net"
import { spawn } from "node:child_process"
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, existsSync, openSync, closeSync, lstatSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir, userInfo } from "node:os"
import { setTimeout as sleep } from "node:timers/promises"

const digest = value => createHash("sha256").update(value).digest("hex")
const folder = "kjs-" + digest(userInfo().username).slice(0, 16)
const preferred = join(tmpdir(), folder)
// macOS 的 sun_path 只有 104 字节，结尾的 NUL 也要占一个字节。
const directory = Buffer.byteLength(join(preferred, "0".repeat(32) + ".sock")) < 104
  ? preferred : join("/tmp", folder)

function prepareSocketDirectory() {
  if (process.platform === "win32") return
  mkdirSync(directory, { recursive:true, mode:0o700 })
  // 回退到共享临时目录时，服务端和客户端都只能使用当前用户的私有目录。
  const stat = lstatSync(directory)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)
    throw Error("编译服务需要私有目录 " + directory)
}

function address(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error("非法会话名")
  return process.platform === "win32" ? "\\\\.\\pipe\\kjs-" + id : join(directory, id + ".sock")
}

export function serviceKey(root, files) {
  return digest(JSON.stringify([resolve(root), process.execPath, process.env.JAVA_HOME, ...files.map(f => digest(readFileSync(f)))])).slice(0,32)
}

// 命名管道只接受同步和退出命令。文件路径、编译参数与可执行程序完全由服务端项目配置决定。
export function serveCompiler(id, sync, close, ttl = 600000) {
  prepareSocketDirectory()
  const clients = new Set()
  let queue = Promise.resolve(), timer, stopping = false
  const schedule = () => {
    clearTimeout(timer)
    if (!clients.size) timer = setTimeout(stop, ttl)
  }
  async function stop() {
    if (stopping) return
    stopping = true
    clearTimeout(timer)
    server.close()
    await queue
    await close()
    for (const peer of clients) peer.end('{"stopped":true}\n')
  }
  const server = createServer(socket => {
    clients.add(socket)
    clearTimeout(timer)
    socket.on("error", () => socket.destroy())
    socket.on("close", () => { clients.delete(socket); if (!stopping) schedule() })
    socket.setEncoding("utf8")
    let data = ""
    socket.on("data", chunk => {
      data += chunk
      if (data.length > 2048) return socket.destroy()
      let end
      while ((end = data.indexOf("\n")) >= 0) {
        const line = data.slice(0,end)
        data = data.slice(end+1)
        if (line === "stop") { void stop(); return }
        if (stopping || line !== "sync") return socket.destroy()
        queue = queue.then(async () => {
          try { socket.write(JSON.stringify({result:await sync()}) + "\n") }
          catch (error) { socket.write(JSON.stringify({error:String(error.stack || error)}) + "\n") }
        })
      }
    })
  })
  server.on("error", error => {
    if (error.code !== "EADDRINUSE") throw error
    clearTimeout(timer)
  })
  server.listen({path:address(id), exclusive:true},schedule)
  process.once("SIGTERM",stop)
  process.once("SIGINT",stop)
}

async function connect(id) {
  return new Promise((accept,reject)=>{
    const socket = createConnection(address(id))
    socket.on("error",reject)
    socket.once("connect",()=>accept(socket))
  })
}

export async function compilerClient(id, script, log) {
  prepareSocketDirectory()
  let socket
  for(let i=0;i<150;i++){
    try { socket=await connect(id); break }
    catch(e){
      if(!["ENOENT","ECONNREFUSED","EBUSY"].includes(e.code)) throw e
      if(!i && !script) return
      if(!i && e.code!=="EBUSY"){
        if (process.platform!=="win32" && e.code==="ECONNREFUSED") rmSync(address(id),{force:true})
        const fd=openSync(log,"a")
        try {
          const child=spawn(process.execPath,[script,id],{windowsHide:true,detached:true,stdio:["ignore",fd,fd]})
          child.unref()
        } finally { closeSync(fd) }
      }
      await sleep(100)
    }
  }
  if (!socket) throw Error("无法连接编译器服务，请检查 " + log)
  let data="", closed=false
  const waiters=[]
  function abort(err) {
    closed=true
    for(const waiter of waiters.splice(0)) waiter.reject(err)
  }
  socket.on("error",abort)
  socket.on("close",()=>abort(Error("编译服务已断开")))
  socket.setEncoding("utf8")
  socket.on("data",chunk=>{
    data+=chunk
    let end
    while((end=data.indexOf("\n"))>=0){
      const waiter=waiters.shift()
      const line=data.slice(0,end)
      data=data.slice(end+1)
      if(!waiter)continue
      try{
        const message=JSON.parse(line)
        if(message.error)waiter.reject(Error(message.error))
        else waiter.resolve(message.result)
      }catch(e){waiter.reject(e)}
    }
  })
  const call=op=>new Promise((resolve,reject)=>{
    if(closed)return reject(Error("编译服务已退出"))
    waiters.push({resolve,reject})
    socket.write(op+"\n")
  })
  return {sync:()=>call("sync"),stop:()=>call("stop"),close:()=>socket.destroy()}
}

// 按内容原子提交。工具链和源码摘要均匹配才可在后台预热期间使用。
export function snapshotFile(dir, id) {
  address(id)
  mkdirSync(dir,{recursive:true})
  const path=join(dir,id+".json")
  return {
    save(key, code) {
      const tmp=path+"."+randomUUID()
      try {
        writeFileSync(tmp,JSON.stringify({key,hash:digest(code),code}))
        renameSync(tmp,path)
      } finally { rmSync(tmp,{force:true}) }
    },
    load(key) {
      if(!existsSync(path))return
      try {
        const record=JSON.parse(readFileSync(path,"utf8"))
        if(record.key===key && record.hash===digest(record.code))return record.code
      } catch(e) { if(!(e instanceof SyntaxError) && e.code!=="ENOENT")throw e }
    }
  }
}
