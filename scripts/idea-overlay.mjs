import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { realpathSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { createServer } from "vite"

// Wait for the real IDEA test starter to report the selected editor and
// caret. --browser permits an actual overlay click in place of the GET.
export async function verifyNavigation(project,java,args,env,browser) {
  const root = realpathSync(project)
  const server = await createServer({root,server:{host:"127.0.0.1",port:0}})
  let child
  try {
    await server.listen()
    const url = server.resolvedUrls.local[0]
    child = spawn(java,args,{env,stdio:["ignore","pipe","inherit"],timeout:360000})
    const exit = once(child,"exit")
    for await (const line of createInterface({input:child.stdout})) {
      console.log(line)
      if (!line.includes("[overlay] IDEA ready")) continue
      if (browser) console.log("[overlay] click the Kotlin location at "+url)
      else {
        const file = join(root,"src/HeaderTitle.kt")+":3:42"
        const response = await fetch(url+"__open-in-editor?file="+encodeURIComponent(file),{
          headers:{"sec-fetch-site":"same-origin"}
        })
        assert.equal(response.status,204)
      }
    }
    assert.equal((await exit)[0],0)
  } finally {
    if (child && child.exitCode===null && !child.signalCode) child.kill()
    await server.close()
  }
}
