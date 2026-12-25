import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname,"../..")
const rounds = Number(process.argv[2] ?? 8)
assert(Number.isInteger(rounds) && rounds>=1 && rounds<=30, "Use 1 to 30 rounds")
const markerRounds=Math.min(rounds,4)
const data = [], markers = []
const median = a => {
  const x = a.slice().sort((a,b)=>a-b)
  return (x[Math.floor((x.length-1)/2)]+x[Math.floor(x.length/2)])/2
}
const p95 = a => a.slice().sort((a,b)=>a-b)[Math.ceil(0.95*a.length)-1]

// Run the two IntelliJ processes sequentially. Only the second sandbox has
// a TS geterr delay override. This never changes a user's IDE preferences.
for (const control of [false,true]) {
  const mode = control ? "geterr-0" : "default"
  console.log("[live]",mode,rounds,"rounds")
  const run = spawnSync(process.execPath,["scripts/idea.mjs","test"],{
    cwd:root, encoding:"utf8",maxBuffer:16*1024*1024,
    env:{...process.env,KJS_TEST_LIVE:"1",KJS_LIVE_MODULE:"0",KJS_LIVE_MARKUP:"1",KJS_LIVE_SAVE:"0",
      KJS_LIVE_CONTROL:control?"1":"0",KJS_LIVE_ROUNDS:String(rounds),KJS_LIVE_MARKUP_ROUNDS:String(markerRounds)}
  })
  if (run.error) throw run.error
  if (run.status!==0 || !run.stdout.includes("[live] PASS")) {
    console.error(run.stdout.slice(-3500),run.stderr.slice(-3500))
    throw Error("IDEA live test failed for "+mode)
  }
  const delay=Number(run.stdout.match(/TS geterr delay=(\d+) ms/)?.[1])
  assert(Number.isFinite(delay) && (!control || delay===0))
  const [before,warm] = run.stdout.split("[live] warm samples begin")
  assert(warm)
  for (const [,edit,round,time] of before.matchAll(/\[live\] automatic ([\w-]+) (\d+) (\d+) ms/g)) {
    markers.push({mode,delay,edit,round:+round,ms:Number(time)})
  }
  const marks=markers.filter(r=>r.mode===mode && r.round>0)
  assert.equal(marks.length,6*markerRounds)
  const latest = new Map()
  let retries=0
  for (const line of warm.split("\n")) {
    if (line.includes("pending diagnostic, attempt")) retries++
    const sample=line.match(/^\[live\] ((?:field|function)-(?:add|change|delete)) ready=(\d+) completion=(\d+) diagnostics=(\d+)/)
    if (!sample) continue
    const [,edit,ready,completion,diagnostics]=sample
    const round=(latest.get(edit) ?? 0)+1
    latest.set(edit,round)
    data.push({mode,delay,edit,round,ready:+ready,completion:+completion,diagnostics:+diagnostics,retries})
    retries=0
  }
  assert.equal(latest.size,6)
  for (const count of latest.values()) assert.equal(count,rounds)
  const sample=data.filter(r=>r.mode===mode)
  console.table([...latest.keys(),"all"].map(edit=>{
    const rows=sample.filter(r=>edit==="all"||r.edit===edit)
    const values=key=>rows.map(x=>x[key])
    const stats={edit,n:rows.length}
    for (const key of ["ready","completion","diagnostics"]) {
      stats[key]=median(values(key))
      stats[key+"_p95"]=p95(values(key))
    }
    const readings=marks.filter(r=>edit==="all"||r.edit===edit).map(r=>r.ms)
    stats.automatic=median(readings)
    stats.automatic_p95=p95(readings)
    return stats
  }))
}

const out=join(root,".kjs/benchmarks/idea-live")
mkdirSync(out,{recursive:true})
for (const [name,rows] of [["samples",data],["automatic",markers]]) {
  assert(rows.length)
  writeFileSync(join(out,name+".csv"),[Object.keys(rows[0]).join(","),...rows.map(row=>Object.values(row).join(","))].join("\n")+"\n")
}
console.table(markers.filter(r=>!r.round))
console.log("[live] Wrote",out)
