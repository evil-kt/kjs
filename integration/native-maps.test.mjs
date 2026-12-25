import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {copyFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
import test from "node:test"
import {extract} from "tar"
import {reactive,watchEffect,toRaw} from "vue"
import {compileProject} from "../tool/compile.mjs"
import {libraryRuntime} from "../lib/packages.js"
import {nativeAbi} from "../lib/native-stdlib.js"

function nativeContracts(kt) {
  const maps=kt.mapFactories(), sets=kt.setFactories()
  for(const map of maps) {
    assert(map instanceof Map && kt.kotlinMap(map))
    assert.equal(Map.prototype.has.call(map,"__missing"),false)
    assert.equal(kt.mapView(map),map)
    assert.equal(kt.readMapView(map),map)
    assert.deepEqual({...map},{})
    assert.equal(map.get,Map.prototype.get)
    assert.equal(map[Symbol.iterator],Map.prototype.entries)
    assert.deepEqual([...map.keys()],kt.mapKeys(map))
    assert.deepEqual([...map.values()],kt.mapValues(map))
  }
  for(const set of sets) {
    assert(set instanceof Set && kt.kotlinSet(set))
    assert.equal(Set.prototype.has.call(set,"__missing"),false)
    assert.equal(kt.setView(set),set)
    assert.equal(kt.readSetView(set),set)
    assert.deepEqual({...set},{})
    assert.equal(set.has,Set.prototype.has)
    assert.equal(set[Symbol.iterator],Set.prototype.values)
    assert.deepEqual([...set],kt.setValues(set))
  }
  assert.equal(kt.kotlinMap(new Map()),false)
  assert.equal(kt.kotlinSet(new Set()),false)
  assert.equal(kt.kotlinMap({}),false)
  for(const group of [maps,sets]){
    assert.equal(group[0].size,0)
    assert.equal(group[1].size,0)
    assert.equal(group.at(-2).size,0)
    assert.equal(group.at(-1).size,1)
    for(const locked of group.slice(-2)) {
      const before=[...locked]
      for(const method of ["delete","clear",group===maps?"set":"add"])
        assert.throws(()=>locked[method]("b",2),/UnsupportedOperationException/)
      assert.deepEqual([...locked],before)
    }
  }
  const a=kt.makeKey(9),b=kt.makeKey(9),c=kt.makeKey(9)
  const m=kt.makeMap(),s=kt.makeSet()
  assert.equal(kt.put(m,a,1),null)
  assert.equal(kt.add(s,a),true)
  assert.equal(kt.get(m,b),1)
  assert.equal(kt.add(s,b),false)
  assert.equal(m.has(b),false)
  assert.equal(s.has(b),false)
  assert.equal(m.set(b,2),m)
  assert.equal(s.add(b),s)
  assert.equal(m.size,2)
  assert.equal(s.size,2)
  assert.equal(kt.get(m,b),2) // prefer exact identity over an equal earlier key
  assert.equal(kt.get(m,c),1)
  // An equal key from JS can coexist with the first key. Use a same-hash
  // distinct key as a control so comparing hashes alone cannot pass.
  const d=kt.makeKey(17)
  const otherMap=kt.makeMap().set(a,1).set(d,2)
  const otherSet=kt.makeSet().add(a).add(d)
  const copy=kt.makeMap().set(c,2).set(kt.makeKey(9),1)
  const group=kt.makeSet().add(c).add(kt.makeKey(9))
  for(const [cmp,left,right,equal] of [[kt.compareMaps,m,otherMap,copy],
    [kt.compareKeys,m,otherMap,copy],[kt.compareSets,s,otherSet,group]]) {
    assert(!cmp(left,right) && !cmp(right,left))
    assert(cmp(left,equal) && cmp(equal,left))
  }
  assert.equal(kt.mapHash(m),kt.mapHash(copy))
  assert.equal(kt.setHash(s),kt.setHash(group))
  assert.equal(m.delete(a),true)
  assert.equal(s.delete(a),true)
  assert.equal(kt.get(m,c),2)
  assert.equal(kt.drop(s,c),true)
  assert.equal(kt.remove(m,c),2)
  assert.equal(kt.has(m,a),false)
  const hostile={hashCode(){throw Error("unexpected hash")},equals(){throw Error("unexpected comparison")}}
  m.set(hostile,9)
  s.add(hostile)
  assert.equal(m.get(hostile),9)
  assert(s.has(hostile))
  m.clear()
  s.clear()
  assert.equal(m.get("missing"),undefined)
  assert.equal(kt.get(m,"missing"),null)
  assert.equal(kt.put(m,"key",undefined),null)
  assert.equal(kt.has(m,"key"),true)
  assert.equal(kt.get(m,"key"),undefined)
  assert.equal(kt.put(m,"key",null),undefined)
  assert.equal(kt.get(m,"key"),null)
  assert.equal(kt.viaKeys(m,"key"),true)
  assert.equal(kt.viaKeys(m,"key"),false)
  for (const key of [null,undefined,NaN,-0,0,"__proto__","constructor","",false,Symbol("key")]) {
    kt.put(m,key,key)
    kt.add(s,key)
  }
  assert.equal(m.size,9)
  assert.equal(s.size,9)
  assert.equal(kt.get(m,null),null)
  assert.equal(kt.get(m,undefined),undefined)
  assert.equal(kt.has(m,undefined),true)
  assert(Number.isNaN(kt.get(m,NaN)))
  assert.equal(kt.contains(s,NaN),true)
  assert.equal(kt.contains(s,-0),true)
  assert.equal(kt.has(m,0),true)
  assert.equal([...m.keys()][3],0)
  assert.deepEqual([...m.keys()],kt.mapKeys(m))
  assert.deepEqual([...s],kt.setValues(s))
  assert.equal(kt.remove(m,undefined),undefined)
  assert(!m.has(undefined) && m.has(null))
  const mapLog=[],setLog=[]
  m.forEach((v,k,owner)=>{assert.equal(owner,m);mapLog.push([k,v])})
  s.forEach((v,k,owner)=>{assert.equal(owner,s);assert.equal(v,k);setLog.push(k)})
  assert.deepEqual(mapLog,[...m])
  assert.deepEqual(setLog,[...s])
  kt.invalidate(m,s,()=>{
    m.delete(null)
    m.set(a,1)
    s.delete(null)
    s.add(a)
  })
  const iterator=m.keys()
  iterator.next()
  kt.put(m,"last",2)
  assert.equal([...iterator].at(-1),"last")
  kt.clearMap(m)
  kt.clearSet(s)
  assert.equal(m.size+s.size,0)
}

function mixed(kt) {
  let seed=412
  const random=n=>((seed=Math.imul(seed,1664525)+1013904223>>>0)%n)
  const m=kt.makeMap(),s=kt.makeSet(), dict=new Map(),group=new Set()
  const keys=[NaN,0,-0,undefined,null,42,"42",false,"__proto__","title",Symbol("symbol"),{},{}]
  const values=["a",23,null,undefined,false,"b",{}]
  const prior=k=>dict.has(k)?dict.get(k):null
  for(let i=0;i<20000;i++) {
    const k=keys[random(keys.length)],v=values[random(values.length)]
    switch(random(15)) {
      case 0: case 1: case 2: assert.equal(kt.put(m,k,v),prior(k));dict.set(k,v);break
      case 3: assert.equal(m.set(k,v),m);dict.set(k,v);break
      case 4: assert.equal(kt.remove(m,k),prior(k));dict.delete(k);break
      case 5: assert.equal(kt.viaKeys(m,k),dict.delete(k));break
      case 6: assert.equal(kt.add(s,k),!group.has(k));group.add(k);break
      case 7: assert.equal(kt.drop(s,k),group.delete(k));break
      case 8: assert.equal(s.add(k),s);group.add(k);break
      case 9: assert.equal(s.delete(k),group.delete(k));break
      case 10: assert.equal(m.delete(k),dict.delete(k));break
      case 11: if(dict.size) {
        const [first,old]=dict.entries().next().value
        assert.equal(kt.replaceFirst(m,v),old)
        dict.set(first,v)
      } break
      case 12: if(i%25===0) {m.clear();dict.clear();kt.clearSet(s);group.clear()} break
      case 13: if(i%29===0) {kt.clearMap(m);dict.clear();s.clear();group.clear()} break
    }
    assert.equal(kt.contains(s,k),group.has(k))
    assert.equal(kt.has(m,k),dict.has(k))
    assert.equal(kt.get(m,k),prior(k))
    assert.deepEqual(kt.mapKeys(m),[...dict.keys()])
    assert.deepEqual(kt.mapValues(m),[...dict.values()])
    assert.deepEqual(kt.setValues(s),[...group])
    assert.deepEqual([...m],[...dict])
    assert.deepEqual([...s],[...group])
  }
}

function manyKeys(kt) {
  const size=100000
  let hashes=0, comparisons=0
  class Key {
    constructor(id){this.id=id}
    hashCode(){hashes++;return this.id%16384}
    equals(other){comparisons++;return other instanceof Key && this.id===other.id}
  }
  const keys=Array.from({length:size},(_,i)=>new Key(i))
  const map=kt.makeMap(), set=kt.makeSet()
  for(const key of keys) {
    assert.equal(kt.put(map,key,key.id),null)
    assert(kt.add(set,key))
  }
  for(const key of keys) {
    const copy=new Key(key.id)
    assert.equal(kt.put(map,copy,key.id+1),key.id)
    assert(!kt.add(set,copy))
    assert(!map.has(copy) && !set.has(copy))
  }
  assert.equal(map.size,size)
  assert.equal(set.size,size)
  const before=[hashes,comparisons]
  // Size is unchanged. The two JS mutations must invalidate the old buckets.
  map.delete(keys[7]);map.set(new Key(-7),500)
  set.delete(keys[7]);set.add(new Key(-7))
  assert.deepEqual([hashes,comparisons],before)
  assert(!kt.has(map,new Key(7)) && !kt.contains(set,new Key(7)))
  assert.equal(kt.remove(map,new Key(-7)),500)
  assert(kt.drop(set,new Key(-7)))
  for(const key of keys) if (key.id!==7) {
    assert.equal(kt.remove(map,new Key(key.id)),key.id+1)
    assert(kt.drop(set,new Key(key.id)))
  }
  assert.equal(map.size+set.size,0)
  // Guard against a linear scan or rebuilding the entire index per lookup.
  assert(hashes<30*size && comparisons<40*size)
}

function observe(kt,proxy) {
  const rawMap=kt?kt.makeMap():new Map(), rawSet=kt?kt.makeSet():new Set()
  rawMap.set("a",1)
  rawSet.add("a")
  // Exercise the raw views first. Their cache must not hide proxy operations.
  if(kt) {kt.mapKeys(rawMap);kt.mapValues(rawMap)}
  const state=reactive({map:rawMap,set:rawSet})
  assert.equal(toRaw(state.map),rawMap)
  assert.equal(toRaw(state.set),rawSet)
  const m=proxy?state.map:rawMap,s=proxy?state.set:rawSet,log=[]
  const stop=watchEffect(()=>log.push([[...state.map],[...state.set],state.map.get("b"),state.set.has("b")]),{flush:"sync"})
  if(kt) {
    kt.put(m,"b",2);kt.add(s,"b")
    kt.replaceFirst(m,4)
    kt.viaValues(m,4)
    kt.viaKeys(m,"b")
    kt.drop(s,"a")
    kt.put(m,"new",3)
    kt.clearMap(m);kt.clearSet(s)
  } else {
    m.set("b",2);s.add("b")
    m.set("a",4);m.delete("a");m.delete("b");s.delete("a")
    m.set("new",3);m.clear();s.clear()
  }
  stop()
  return log
}

test("Kotlin Map/Set factories use native storage across inline, shared and per-file builds",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs maps ")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const shared="@evil-kt/stdlib"
  const json=(name,value)=>writeFileSync(join(root,name),JSON.stringify(value))
  mkdirSync(join(root,"src"))
  copyFileSync(join(import.meta.dirname,"native/Maps.kt"),join(root,"src/Maps.kt"))
  json("package.json",{name:"native-maps",type:"module",dependencies:{[shared]:"2.5.0"}})
  execFileSync(process.execPath,[join(import.meta.dirname,"../packages/stdlib/pack.mjs"),root])
  const dir=join(root,"node_modules",shared)
  mkdirSync(dir,{recursive:true})
  await extract({file:join(root,"evil-kt-stdlib-2.5.0.tgz"),cwd:dir,strip:1})
  let prior
  for(const mode of ["inline","shared","files"]) await t.test(mode,async t=>{
    json("kotlin.json",{name:"collections",platform:"kotlin",compilerPlugins:mode==="files"?["kjs"]:[],
      compilerOptions:{freeCompilerArgs:mode==="files"?["-Xir-per-file"]:[]},
      output:{type:"library",dir:"dist",stdlib:mode!=="inline"?shared:undefined}})
    const {js,klib}=await compileProject(root)
    assert.equal(libraryRuntime(klib).abi,nativeAbi)
    const kt=await import(pathToFileURL(js).href+"?"+mode)
    kt.contracts()
    nativeContracts(kt)
    if(mode==="shared") prior=kt
    if(mode==="files"){
      assert.equal(prior.makeMap().constructor,kt.makeMap().constructor)
      assert.equal(prior.makeSet().constructor,kt.makeSet().constructor)
      assert(kt.kotlinMap(prior.makeMap()) && prior.kotlinSet(kt.makeSet()))
    }
    if(mode==="inline") {
      await t.test("20,000 interleaved Kotlin/JS mutations",()=>mixed(kt))
      await t.test("100,000 structural keys, collisions and same-size JS replacement",()=>manyKeys(kt))
    }
    for(const proxy of [false,true]){
      const baseline=observe(null,proxy)
      assert.equal(baseline.length,proxy?10:1)
      assert.deepEqual(observe(kt,proxy),baseline)
    }
  })
})

