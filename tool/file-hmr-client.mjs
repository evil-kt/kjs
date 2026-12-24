// The Kotlin component definitions are created once by KSP factories.
// Only their imported class accessors need to follow the latest ESM.
const scopes = new Map()

// Moving a file within its package can leave all ESM bytes identical.
// Refresh the Vue source location without remounting the component.
export function relocate({scope,files}) {
  const target=scopes.get(scope)
  if (!target) return
  for (const [name,file] of Object.entries(files)) {
    const record=target.records.get(name)
    if (record) record.def.__file=file
  }
}
if (import.meta.hot) import.meta.hot.on("kjs:relocated",relocate)

export function install(scope, initial, files, runtime) {
  // A reverse TS import can evaluate the entry again during an update.
  // Vue's existing records and the live component accessors must survive.
  if (scopes.has(scope)) return
  if (!runtime?.createRecord || !runtime.reload || !initial.__kjsComponents) {
    console.warn("[kjs] Missing HMR runtime or component index",scope,!!runtime,!!initial.__kjsComponents)
    return
  }
  const definitions = initial.__kjsComponents()
  const records = new Map()
  for (const [name, file] of Object.entries(files)) {
    const def = definitions[name]
    if (typeof def?.setup !== "function") {
      console.warn("[kjs] Missing setup for",name)
      continue
    }
    const id = "kjs:" + scope + ":" + name
    Object.assign(def, {__hmrId:id, __file:file})
    if (runtime.createRecord(id, def) !== false) records.set(name,{id,def})
    else console.warn("[kjs] Duplicate component",name)
  }
  scopes.set(scope,{runtime,records})
}

export function replace(hot, cell, next, nextTick, owner) {
  if (!next) return
  const {scope,names,changed,getters,timestamp,mode} = next
  const target = scopes.get(scope)
  if (!target || names.length !== cell.names.length || names.some((name,i) => cell.names[i] !== name) ||
      changed.some(name => !target.records.has(name) || !names.includes(name))) {
    hot.invalidate(!target ? "Kotlin HMR scope missing: "+scope :
      "Kotlin component contract changed: "+JSON.stringify({names,changed,previous:cell.names,registered:[...target.records.keys()]}))
    return
  }
  cell.getters = getters
  const affected = owner ? changed.filter(name=>name===owner) : changed
  if (!affected.length) return
  // The root's Vue reload can mount children synchronously. Let all Vite
  // accept callbacks switch their getters before mounting any of them.
  queueMicrotask(()=>{
    for (const name of affected) {
      const { id, def } = target.records.get(name)
      target.runtime.reload(id,{...def})
      console.info("[kjs] reload",name)
    }
    if (timestamp) nextTick(()=>hot.send("kjs:applied",{timestamp,mode,components:affected}))
  })
}
