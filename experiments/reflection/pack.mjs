import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { zipSync, unzipSync, strToU8 } from "fflate"

const root=import.meta.dirname
const base=resolve(root,"../../.kjs/reflection-2.5.0")
const release=resolve(root,"../../release")
mkdirSync(release,{recursive:true})
const data = {
  "demo.mjs":readFileSync(join(root,"demo.mjs")),
  "schema-only.mjs":readFileSync(join(base,"schema/out/catalog.mjs")),
  "consumer.mjs":readFileSync(join(base,"consumer/out/consumer.mjs")),
  "results.json":readFileSync(join(base,"results.json")),
  "README.md":strToU8("# Kotlin/JS 反射运行样例\n\n在解压目录用 Node.js 22 或新版运行 `node demo.mjs`。无需安装 npm 依赖。\n\n"+
    "`catalog.mjs` 是开启按标记导出、经 DCE 链接的模块。`schema.json` 是其中实际元数据的阅读副本。"+
    "`schema-only.mjs` 只导出描述。`consumer.mjs` 由另一个 Kotlin 编译进程从 `catalog.klib` 生成。"+
    "`results.json` 记录 Kotlin/JS 2.5.0 下的五组体积对照。`Models.kt` 与 `Consumer.kt` 是样本源码。\n\n"+
    "这是实验性的模块级反射子集。元数据会列出非公开成员，但分发器不会为其生成访问动作。\n")
}
for (const file of ["catalog.mjs","catalog.d.mts","catalog.klib","schema.json"])
  data[file]=readFileSync(join(base,"marked/out",file))
for (const file of ["Models.kt","Consumer.kt"]) data[file]=readFileSync(join(root,"sample",file))
const payload=zipSync(data,{level:9})
const temp=mkdtempSync(join(tmpdir(),"kjs-reflection-"))
try {
  for (const [name,bytes] of Object.entries(unzipSync(payload)))writeFileSync(join(temp,name),bytes)
  execFileSync(process.execPath,["demo.mjs"],{cwd:temp,stdio:"inherit"})
  const dest=join(release,"kjs-reflection-demo-2.5.0.zip")
  writeFileSync(dest,payload)
  console.log("Verified reflection demo",dest)
} finally {rmSync(temp,{recursive:true,force:true})}
