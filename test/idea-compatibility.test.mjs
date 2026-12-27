import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {checkReleaseCompatibility,negotiateIdea,validateIdeaManifest} from "../tool/idea-compatibility.mjs"

const pkg=JSON.parse(readFileSync(new URL("../package.json",import.meta.url)))
const runtime="project-language-runtime"
const live="live-typescript", rename="cross-language-rename"
const fixture=override=>({...pkg,kjsIdea:{...pkg.kjsIdea,...override}})

test("release pairs the CLI with a compatible host using numeric minimum versions",()=>{
  checkReleaseCompatibility(pkg)
  const ten={...fixture({minPluginVersion:"0.0.9"}),version:"0.0.10"}
  checkReleaseCompatibility(ten)
  assert.throws(()=>checkReleaseCompatibility({...fixture({minPluginVersion:"0.0.10"}),version:"0.0.9"}),/exceeds/)
  for (const minPluginVersion of ["0.2","v1.2.3","1.02.3","^1.2.3","latest",null])
    assert.throws(()=>validateIdeaManifest(fixture({minPluginVersion})),/minimum/)
})

test("the Node handshake confirms the installed requirements and only negotiated features",()=>{
  const capabilities={required:[runtime],optional:[live,rename,"future-capability"]}
  const next=fixture({capabilities})
  const selected=negotiateIdea(next,[rename,runtime,"irrelevant"])
  assert.deepEqual(selected,{requirements:next.kjsIdea,capabilities:[runtime,rename]})
  assert.throws(()=>negotiateIdea(next,[live,rename]),/required/)
  assert.throws(()=>negotiateIdea(fixture({capabilities:{required:[runtime,"future"],optional:[]}}),[runtime]),/required/)
})

test("malformed capabilities and incompatible release metadata are rejected",()=>{
  for (const override of [{language:2},{typeIR:"other"},{protocol:1}])
    assert.throws(()=>validateIdeaManifest(fixture(override)),/protocol/)
  for (const capabilities of [
    {required:[],optional:[runtime]}, {required:[runtime],optional:[runtime]},
    {required:[runtime],optional:[live,live]}, {required:[runtime],optional:[{}]},
    {required:[runtime],optional:["<a>"]}, {required:[runtime]}, null
  ]) assert.throws(()=>validateIdeaManifest(fixture({capabilities})),/capabilities/)
})
