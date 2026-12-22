// Vue tracks instances by __hmrId. Every Kotlin rebuild creates a fresh set
// of JS objects, but an old parent's render closure may still hold any earlier
// definition. Forward setup through a stable cell, including for lazy mounts.
export function connect(initial, runtime, fallback, report = () => {}) {
  const revision = initial.__kjsRevision
  if (revision?.text) initial.__kjsSetText(revision.text)
  const unavailable = reason => next => { if (next) fallback(reason) }
  if (!revision || !initial.__kjsComponents || !runtime?.createRecord || !runtime.reload) {
    return unavailable("missing HMR runtime or metadata")
  }
  const records = new Map()
  const definitions = initial.__kjsComponents()
  for (const [name, version] of Object.entries(revision.components)) {
    const id = "kjs:" + revision.scope + ":" + name
    const def = definitions[name]
    if (typeof def?.setup !== "function") return unavailable("invalid component " + name)
    const cell = { id, hash: version.hash, setup: def.setup }
    // Vue uses setup.length to decide whether it must pass SetupContext.
    cell.forward = function (props, context) { return cell.setup(props, context) }
    Object.assign(def, { __hmrId: id, __file: version.file, setup: cell.forward })
    if (runtime.createRecord(id, def) === false) return unavailable("duplicate component " + name)
    records.set(name, cell)
  }

  return next => {
    if (!next) return // A failed edit must not destroy the running application.
    const update = next.__kjsRevision
    if (!update || !next.__kjsComponents || update.scope !== revision.scope || update.shared !== revision.shared ||
        Object.keys(update.components).length !== records.size) return fallback("shared code or component contract changed")
    if (update.text) next.__kjsSetText(update.text)
    const definitions = next.__kjsComponents()
    const changes = []
    for (const [name, cell] of records) {
      const def = definitions[name]
      const version = update.components[name]
      if (!version || typeof def?.setup !== "function") return fallback("component set changed")
      if (cell.hash !== version.hash) changes.push({ cell, name, def, hash: version.hash, setup: def.setup })
      Object.assign(def, { __hmrId: cell.id, __file: version.file, setup: cell.forward })
    }
    // Publish all implementations before Vue starts rendering any parent.
    for (const change of changes) {
      change.cell.hash = change.hash
      change.cell.setup = change.setup
    }
    for (const { cell, name, def } of changes) {
      runtime.reload(cell.id, def)
      report(name)
    }
    return changes.length
  }
}
