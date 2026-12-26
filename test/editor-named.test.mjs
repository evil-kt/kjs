import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync, existsSync} from "node:fs"
import {resolve} from "node:path"
import {projectAt} from "../tool/project.mjs"
import {projectApi} from "../tool/api.mjs"
import {editorAlias} from "../tool/symbols.mjs"

const root=resolve(import.meta.dirname,"..")
const read=path=>readFileSync(resolve(root,path),"utf8")

test("the editor gives Store a paired identity and Page a real generic argument, leaving build inputs intact",()=>{
  const app=()=>projectAt(resolve(root,"examples/native-store"))
  const cli=projectApi(app())
  const editor=projectApi(app(),undefined,{idea:true})
  const [alias]=editor.npm.keys()
  const original=cli.npm.get(alias)
  assert.equal(editor.npm.get(alias),original)
  assert.match(original,/typealias Store<T0> = @dev\.kjs\.JsView/)
  assert.match(original,/external val Store:/)
  assert.doesNotMatch(original,/dev\.kjs\.editor/)
  const text=editor.editorBindings.get("Npm_"+alias+".kt")
  assert.match(text,/typealias Store<T0> = dev\.kjs\.editor\.named\.runtime\.row_[a-f\d]{24}\.Store<T0>/)
  assert.match(text,/typealias default = dev\.kjs\.editor\.named\.runtime\.row_[a-f\d]{24}\.BookStore/)
  assert.match(text,/typealias Page<T0> = dev\.kjs\.editor\.named\.row_[a-f\d]{24}\.Page<T0>/)
  assert.doesNotMatch(text,/external (?:class|interface|val Store|val default)|Shape_/)
  const store=editor.symbols.find(s=>s.export==="Store")
  const types={}
  const hidden=editorAlias({...store,export:"ReadStore",value:null},types)
  assert.doesNotMatch(hidden,/\.runtime\./)
  assert.equal(types[store.type.view],"Store")
  assert.ok(hidden.includes(store.type.view))
})

test("IDEA and CLI share the original K2 without compiler overlays",()=>{
  for (const file of ["tool/idea-home.mjs","idea/src/IdeaHooks.kt"]) assert.equal(existsSync(resolve(root,file)),false)
  assert.doesNotMatch(read("tool/idea-launch.mjs"),/sandboxHome|idea-home\.mjs|overlay\/Overlay|kjs\.stock/)
  assert.equal(existsSync(resolve(root,"compiler/overlay/Overlay.kt")),false)
  assert.doesNotMatch(read("tool/compiler.mjs"),/OverlayKt|compiler\/overlay/)
  assert.doesNotMatch(read("src/kotlin.ts"),/compiler\/overlay|js-backend-/)
  assert.doesNotMatch(read("idea/src/ProjectSync.kt"),/IdeaHooks|KJS_IDEA_STOCK/)
})
