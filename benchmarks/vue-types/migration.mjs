import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"

// Frozen from the 0.16 release before changing the compiler. A stable total
// can hide two calls swapping routes or a typed field becoming dynamic.
const baseline = JSON.parse(readFileSync(new URL("./baseline-0.16.json",import.meta.url),"utf8"))

export function compareMigration({ vue, ts }, survey, calls, detached) {
  assert.equal(vue,baseline.vue)
  assert.equal(ts,baseline.ts)
  assert.deepEqual(survey.map(s=>s.name),baseline.rows.map(s=>s.name))
  const indexed = new Map(calls.filter(c=>c.scope==="call").map(c=>[c.name,c]))
  const offline = new Set(detached.map(t=>t.name))
  const prior = new Set(baseline.detached)
  const changes = []
  for (const [i,s] of survey.entries()) {
    const {actual,view,oracle,tsView} = indexed.get(s.name)
    const after = {...s,actual,view,oracle,tsView,offline:offline.has(s.name)}
    const before = {...baseline.rows[i],offline:prior.has(s.name)}
    for (const [field,value] of Object.entries(before)) {
      if (!isDeepStrictEqual(value,after[field])) changes.push({name:s.name,field,before:value,after:after[field]})
    }
  }
  return {version:baseline.version, changed:new Set(changes.map(c=>c.name)).size, changes}
}
