import { createServer, createConnection } from "node:net"
import { once } from "node:events"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// The trusted IDEA project already owns a Node child and a private stdout
// channel. Relay only source locations, never editor commands or arguments.
const marker = "navigation.sock.path"
const valid = n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647
export async function startNavigation(directory, inputs, send) {
  const temp = mkdtempSync("/tmp/kjs-idea-")
  const endpoint = join(temp,"jump.sock")
  const server = createServer(socket=>{
    socket.setEncoding("utf8")
    socket.setTimeout(2000,()=>socket.destroy())
    socket.on("error",()=>socket.destroy())
    let data = ""
    socket.on("data",chunk=>{
      data += chunk
      if (data.length>8192) return socket.destroy()
      if (!data.endsWith("\n") || socket.writableEnded) return
      try {
        const {file,line,column} = JSON.parse(data)
        if (!inputs.has(file) || !valid(line) || !valid(column) || realpathSync(file)!==file) return socket.destroy()
        send({event:"navigate",file,line,column})
        socket.end("ok")
      } catch { socket.destroy() }
    })
  })
  const close = async () => {
    if (server.listening) await new Promise(resolve=>server.close(resolve))
    rmSync(temp,{recursive:true,force:true})
  }
  try {
    server.listen(endpoint)
    await once(server,"listening")
    writeFileSync(join(directory,marker),endpoint,{mode:0o600})
    return {close}
  } catch (error) { await close(); throw error }
}

export async function navigate(root, location) {
  let endpoint
  try {
    endpoint = readFileSync(join(root,".kjs-idea",marker),"utf8")
    if (!/^\/tmp\/kjs-idea-[a-zA-Z0-9]{6}\/jump\.sock$/.test(endpoint)) return false
  } catch { return false }
  return new Promise(resolve=>{
    const client = createConnection(endpoint)
    // IDEA's Node child may still be generating declarations on first import.
    client.setTimeout(15000,()=>client.destroy())
    client.on("error",()=>client.destroy())
    client.on("close",()=>resolve(false))
    client.on("connect",()=>client.write(JSON.stringify(location)+"\n"))
    let reply=""
    client.on("data",data=>{reply+=data; if (reply.length>2) client.destroy()})
    client.on("end",()=>resolve(reply==="ok"))
  })
}

// Reuse the native Vite link. Other editors, non-kjs files and projects
// without a live IDE bridge retain Vite's original open-in-editor behavior.
export function editorMiddleware(server, locations) {
  const url = server.config.base+"__open-in-editor"
  return async (req,res,next)=>{
    if (req.method!=="GET" || !req.url.startsWith(url+"?")) return next()
    const requested = new URL(req.url,"http://localhost").searchParams.get("file")
    const loc = locations().find(l=>l.file.endsWith(".kt") && requested===l.file+":"+l.line+":"+l.column)
    if (!loc) return next()
    if (!["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress) ||
        (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"]!=="same-origin")) {
      res.writeHead(403).end()
      return
    }
    if (await navigate(server.config.root, loc)) res.writeHead(204).end()
    else next()
  }
}
