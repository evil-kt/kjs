import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {appendFileSync,readFileSync,writeFileSync} from "node:fs"
import {verifyPlugin} from "./idea-installed.mjs"
import {selectedKmrSources} from "./kmr-sources.mjs"

const root=new URL("../",import.meta.url)
const {version}=JSON.parse(readFileSync(new URL("package.json",root),"utf8"))
assert.match(version,/^\d+\.\d+\.\d+$/)
const name=`kjs-idea-${version}.zip`
const archive=readFileSync(new URL("release/"+name,root))
verifyPlugin(archive, version, {requireJavaScript:true,kmrSource:selectedKmrSources().sha256})
const sha256=createHash("sha256").update(archive).digest("hex")
writeFileSync(new URL("release/"+name+".sha256",root),sha256+"  "+name+"\n")
if (process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT,`version=${version}\nsha256=${sha256}\n`)
console.log("[release] verified",name,sha256)
