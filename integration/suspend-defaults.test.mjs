import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import test from "node:test"
import {developmentSession} from "../tool/index.mjs"

test("resident suspend defaults, JS override dispatch and undo across files",{timeout:200000},async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-suspend-defaults-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(path,text)=>writeFileSync(join(root,path),text)
  mkdirSync(join(root,"src"))
  put("package.json",JSON.stringify({name:"defaults",private:true,type:"module"}))
  put("kotlin.json",JSON.stringify({name:"defaults",platform:"browser",coroutines:true}))
  put("src/Api.kt",`package sample
import kotlinx.coroutines.delay
object Api {
    var trace = ""
    fun step(code: String, value: Int): Int { trace += code; return value }
    suspend fun messages(page: Int = step("p", 1), size: Int = step("s", 10),
                         bot: Int? = step("b", 3), status: String? = null): String {
        trace += "["
        delay(1)
        trace += "]"
        return "$page/$size/$bot/$status"
    }
    fun plain(n: Int = step("d", 4)) = n
    internal suspend fun hidden(n: Int = step("h", 8)): Int { delay(1); return n }
}
`)
  const caller=n=>`package sample
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
fun target(): dynamic = Api
suspend fun summary(): String {
    Api.trace = ""
    val a = Api.messages(size = Api.step("x", 2), status = "ok")
    val b = coroutineScope { async { Api.messages(bot = null) }.await() }
    val c = Api.messages(5, 6, 7, null)
    val d = Api.plain()
    val e = Api.hidden()
    return "$a|$b|$c|$d|$e|\${Api.trace}|${n}"
}
`
  const run=()=>execFileSync(process.execPath,["--input-type=module","-e",
    `import {summary,target} from "./.kjs/dev/kotlin_defaults/sample/Screen.export.mjs"
     console.log(await summary())
     target().messages = async (...args) => "override/" + args.length
     console.log(await summary())`
  ],{cwd:root,encoding:"utf8"}).trim()
  const session=developmentSession(root)
  try {
    for (const [round,n] of [0,1,2,0].entries()) {
      put("src/Screen.kt",caller(n))
      const result=await session.build()
      if (round) {
        assert.equal(result.stats.mode,"incremental")
        assert.equal(result.stats.fir,"resident")
        assert.equal(result.stats.backend,"resident")
        assert.deepEqual(result.stats.files,["Screen.kt"])
      }
      assert.equal(run(),[
        "1/2/3/ok|1/10/null/null|5/6/7/null|4|8|xpb[]ps[][]dh|"+n,
        "override/4|override/4|override/4|4|8|xdh|"+n
      ].join("\n"))
    }
  } finally { await session.close() }
})
