import assert from "node:assert/strict"
import test from "node:test"
import { projectedName, validModulePath } from "../tool/module-names.mjs"
import { verifyInvocation } from "../tool/klib.mjs"

test("npm packages, virtual classifiers and portable signatures share segment rules",()=>{
  const signature=name=>["invoke","test:render",["context",""],["result",name]]
  for(const path of ["sample-controls","sample-controls.sub-path","@my-scope.controls","@my-scope.my-lib.sub-path"]) {
    const name="npm."+path+".ActionNode"
    assert.ok(validModulePath("npm",path.split(".")))
    assert.ok(projectedName(name))
    assert.deepEqual(verifyInvocation(signature(name)),signature(name))
  }
  const nested="left/Rows.js.RowsView.Ref"
  assert.deepEqual(verifyInvocation(signature(nested)),signature(nested))
  for(const name of ["left/../Rows.js.Ref","/absolute/Rows.js.Ref","npm.@scope.ActionNode","npm.sample.@x.ActionNode","npm..ActionNode",
      "npm.sample-controls.Action-Node","npm../.N","npm.foo/bar.Node","other.my-lib.Node","npm.-.Node","npm.foo.\x60N\x60"]) {
    assert.equal(projectedName(name),false,name)
    assert.throws(()=>verifyInvocation(signature(name)),/Invalid kjs invoke contract/)
  }
  assert.equal(validModulePath("local",["@scoped","pkg"]),false)
  assert.equal(projectedName("dev.demo.Receiver"),true)
  assert.throws(()=>verifyInvocation(["invoke","test:go",["context","npm.my-lib.Receiver"],["result","kotlin.Unit"]]))
})

test("wire-key renaming is simultaneous and still rejects collisions",()=>{
  const rename=(a,b)=>["key",a,["property",b]]
  const call=(...keys)=>["invoke","test:go",["context",""],["result","kotlin.Unit"],["keys","",...keys],
    ["optional","value",["string",""]],["optional","body",["string",""]]]
  verifyInvocation(call(rename("value","body"),rename("body","dsl:body")))
  assert.throws(()=>verifyInvocation(call(rename("value","body"))),/Invalid invoke property/)
  assert.throws(()=>verifyInvocation(call(rename("value","target"),rename("body","target"))),/Invalid invoke property/)
})
