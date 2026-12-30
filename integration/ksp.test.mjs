import assert from "node:assert/strict"
import test from "node:test"
import {execFileSync} from "node:child_process"
import {readFileSync,writeFileSync,realpathSync,mkdtempSync,mkdirSync,rmSync,readdirSync,renameSync,existsSync,statSync} from "node:fs"
import {join,delimiter} from "node:path"
import {tmpdir} from "node:os"
import {zipSync,strToU8} from "fflate"
import {provision} from "../lib/toolchain.js"
import {developmentSession} from "../tool/index.mjs"

async function processor(root) {
  const folder=join(root,"node_modules/fixture")
  mkdirSync(folder,{recursive:true})
  const path=join(folder,"processor.jar")
  const out=join(root,"classes")
  const {java,compiler,ksp}=await provision({packages:[{processors:[{path}],compilerPlugins:[],libraries:[]}],
    kotlin:"2.5.0",platforms:["kotlin"]})
  execFileSync(java,["-cp",compiler.join(delimiter),"org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
    "-no-stdlib","-no-reflect","-jvm-target","17","-classpath",ksp.join(delimiter),"-d",out,
    join(import.meta.dirname,"ksp/Generator.kt")],{stdio:"inherit"})
  const entries={"META-INF/services/com.google.devtools.ksp.processing.SymbolProcessorProvider":strToU8("sample.Generator")}
  for(const file of readdirSync(out,{recursive:true}).filter(p=>p.endsWith(".class")))
    entries[file.replaceAll("\\","/")]=readFileSync(join(out,file))
  writeFileSync(path,zipSync(entries))
  writeFileSync(join(folder,"package.json"),JSON.stringify({name:"fixture",version:"1.0.0",kjs:{format:1,processors:["./processor.jar"]}}))
}

test("KSP owns generated sources across edits, additions, moves, removals and failed publication",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs processor ")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  await processor(root)
  writeFileSync(join(root,"package.json"),JSON.stringify({name:"books",type:"module",dependencies:{fixture:"1.0.0"}}))
  const config=extra=>writeFileSync(join(root,"kotlin.json"),JSON.stringify({name:"books",platform:"browser",...extra}))
  config({})
  mkdirSync(join(root,"src"))
  const src=name=>join(root,"src",name+".kt")
  const put=(name,value)=>writeFileSync(src(name),'package model\ninternal fun '+name+'(): String = "' + value + '"\n')
  const output=name=>join(root,".kjs/dev/generated/generated",name+"Generated.kt")
  const published=()=>execFileSync(process.execPath,["--input-type=module","-e",
    'import {titles} from "./.kjs/dev/books.mjs"; console.log(titles())'],{cwd:root,encoding:"utf8"}).trim()
  put("Book","apple")
  put("Album","blue")
  writeFileSync(src("Entry"),'package app\nimport generated.*\nfun titles(): String = generatedBook() + "/" + generatedAlbum()')
  const session=developmentSession(root)
  try {
    const first=await session.build()
    assert.equal(first.stats.ksp.isolating,true)
    assert.equal(first.stats.ksp.owners.length,2)
    assert.equal(published(),"apple/blue")
    const album=statSync(output("Album"),{bigint:true}).mtimeNs
    put("Book","pear")
    const edit=await session.build()
    assert.deepEqual(edit.stats.ksp.processed,[join("src","Book.kt")])
    assert.deepEqual(edit.stats.files.toSorted(),["Book.kt","BookGenerated.kt"])
    assert.equal(edit.stats.mode,"incremental")
    assert.equal(statSync(output("Album"),{bigint:true}).mtimeNs,album)
    assert.match(readFileSync(output("Book"),"utf8"),/pear/)
    assert.equal(published(),"pear/blue")
    put("Music","song")
    const add=await session.build()
    assert.ok(existsSync(output("Music")))
    assert.deepEqual(add.stats.ksp.processed,[join("src","Music.kt")])
    mkdirSync(join(root,"src/records"))
    const moved=join(root,"src/records/Music.kt")
    renameSync(src("Music"),moved)
    const move=await session.build()
    assert.ok(move.stats.ksp.owners.some(o=>o.source===join("src","records","Music.kt")))
    assert.ok(move.stats.ksp.owners.every(o=>o.source!==join("src","Music.kt")))
    rmSync(moved)
    const remove=await session.build()
    assert.ok(!existsSync(output("Music")))
    assert.equal(remove.stats.ksp.owners.length,2)
    assert.equal(published(),"pear/blue")
    // KSP succeeded but Kotlin rejected the edited caller. The private
    // generated file must not have leaked to the last usable output.
    put("Book","broken")
    writeFileSync(src("Book"),readFileSync(src("Book"),"utf8")+"fun invalid() = missing()")
    await assert.rejects(session.build(),/unresolved reference.*missing/i)
    assert.match(readFileSync(output("Book"),"utf8"),/pear/)
    assert.equal(published(),"pear/blue")
    put("Book","reject")
    await assert.rejects(session.build(),/No output for rejected input/)
    assert.equal(published(),"pear/blue")
    assert.match(readFileSync(output("Book"),"utf8"),/pear/)
    put("Book","fixed")
    await session.build()
    assert.equal(published(),"fixed/blue")
    config({kspOptions:{aggregate:"true"}})
    const full=await session.build()
    assert.equal(full.stats.ksp.isolating,false)
    put("Book","third")
    const aggregate=await session.build()
    assert.equal(aggregate.stats.mode,"cold")
    assert.equal(aggregate.stats.ksp.isolating,false)
    assert.equal(published(),"third/blue")
    config({kspOptions:{unowned:"true"}})
    assert.equal((await session.build()).stats.ksp.isolating,false)
    put("Album","winter")
    assert.equal((await session.build()).stats.mode,"cold")
    assert.equal(published(),"third/winter")
  } finally {await session.close()}
})
