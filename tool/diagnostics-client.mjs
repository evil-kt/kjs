// Vite owns the overlay, its links and keyboard controls. Close only our own
// diagnostic, before the next update. Otherwise Vite reloads on the first
// update after an error, and an exact undo has no update to clear it at all.
if (import.meta.hot) {
  const hot = import.meta.hot
  const waiting = document.body.hasAttribute("data-kjs-waiting")
  let active = false, replay = false
  function dismiss() {
    const overlays = document.querySelectorAll("vite-error-overlay")
    for (const overlay of overlays) overlay.close()
    return overlays.length > 0
  }
  hot.on("vite:error", ({err})=>{ active = err.plugin === "kjs:kotlin-js" })
  hot.on("kjs:recovered", ()=>{
    if (!active) return
    active = false
    dismiss()
  })
  // An unrelated style or module update cannot fix a Kotlin error.
  hot.on("vite:beforeUpdate",()=>{ replay = active && dismiss() })
  hot.on("vite:afterUpdate",()=>{
    if (active && replay) hot.send("kjs:diagnostics",{waiting})
    replay = false
  })
  hot.send("kjs:diagnostics",{waiting})
}
