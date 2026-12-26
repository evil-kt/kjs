import { setImmediate as nextTurn } from "node:timers/promises"

// Each provider owns one environment. Its index(overlays, renames, signal)
// may be local or async. Results use physical document paths and UTF-16
// ranges. A failed environment must never look like a successful empty index.
export function referenceChannel(messages, send, providers) {
  let latest = -1, pending, running, active, closed = false
  async function drain() {
    while (pending && !closed) {
      // Multiple edits often arrive in the same stdin chunk. Start only the
      // newest one and never re-enter a provider with a mutable Program.
      await nextTurn()
      if (closed) return
      const {revision, overlays, renames, declarations} = pending
      pending = undefined
      active = new AbortController()
      const {signal} = active
      const documents = new Map(Object.entries(overlays))
      const drafts = new Map(Object.entries(declarations ?? {}))
      const results = await Promise.all(providers.map(async provider => {
        try {
          return await provider.index(documents,renames,signal,drafts)
        } catch (error) {
          return {module:provider.module, problems:[error.message ?? String(error)],
            documents:[], links:[], navigation:[]}
        }
      }))
      active = undefined
      if (!closed && !signal.aborted && revision===latest)
        send({event:"references",revision,results})
    }
  }

  function schedule() {
    if (!running && pending && !closed) running = drain().finally(() => {
      running = undefined
      schedule()
    })
  }
  function receive(line) {
    let request
    try {
      request = JSON.parse(line)
      if (request?.event==="editor") return
      if (!Number.isSafeInteger(request?.revision) || !request.overlays || !Array.isArray(request.renames))
        throw Error("Invalid reference request")
      if (request.declarations!==undefined && (!request.declarations || typeof request.declarations!=="object" ||
          Array.isArray(request.declarations) || Object.values(request.declarations).some(t=>typeof t!=="string")))
        throw Error("Invalid declaration snapshot")
    } catch (error) {
      send({event:"references",revision:request?.revision ?? -1,error:error.message})
      return
    }
    if (request.revision<=latest) return
    latest = request.revision
    pending = request
    active?.abort()
    schedule()
  }

  messages.on("line",receive)
  return { async close() {
    closed = true
    messages.off("line",receive)
    active?.abort()
    await running
    await Promise.all(providers.map(provider => provider.dispose()))
  }}
}
