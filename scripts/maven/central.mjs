import { setTimeout as sleep } from "node:timers/promises"
import { bundleName, coordinate } from "./publication.mjs"

const api = "https://central.sonatype.com/api/v1/publisher/"
const states = new Set(["PENDING","VALIDATING","VALIDATED","PUBLISHING","PUBLISHED","FAILED"])
const types = new Map([["stage","USER_MANAGED"], ["publish","AUTOMATIC"]])

function deploymentId(value) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value))
    throw Error("Expected a Central deployment ID")
  return value
}

// Inject transport for tests only. Real credentials are bound to Central's
// HTTPS origin, with redirects disabled even for status requests.
export function central(env, {request = fetch, wait = sleep, log = console.log} = {}) {
  const {MAVEN_CENTRAL_USERNAME:user, MAVEN_CENTRAL_PASSWORD:password} = env
  if (!user || !password || /[:\r\n]/.test(user) || /[\r\n]/.test(password))
    throw Error("Set MAVEN_CENTRAL_USERNAME and MAVEN_CENTRAL_PASSWORD to the Central Portal token pair")
  const token = Buffer.from(user + ":" + password).toString("base64")
  const post = (url, body) => request(url, {
    method:"POST", redirect:"error", headers:{Authorization:"Bearer " + token},
    signal:AbortSignal.timeout(body ? 120_000 : 30_000), body
  })

  async function upload(mode, bytes) {
    const type = types.get(mode)
    if (!type) throw Error("Unknown publishing mode")
    const url = new URL("upload", api)
    url.searchParams.set("name", coordinate)
    url.searchParams.set("publishingType", type)
    const form = new FormData()
    form.append("bundle", new Blob([bytes], {type:"application/octet-stream"}), bundleName)
    // Never replay a POST which might have queued a deployment.
    let response
    try {
      response = await post(url, form)
      if (response.status === 201) return deploymentId((await response.text()).trim())
    } catch {
      throw Error("Upload result unknown. Check Central Portal before retrying.")
    }
    throw Error("Central upload returned HTTP " + response.status + ". Check Central Portal before retrying.")
  }

  async function status(id) {
    const url = new URL("status", api)
    url.searchParams.set("id", deploymentId(id))
    // Only the read-only status endpoint is retried on transient failures.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await wait(2000 * attempt)
      let response
      try {
        response = await post(url)
      } catch {
        continue
      }
      if (response.status === 429 || response.status >= 500) continue
      if (!response.ok) throw Error("Central status returned HTTP " + response.status)
      const info = await response.json().catch(() => null)
      if (info?.deploymentId !== id || !states.has(info.deploymentState))
        throw Error("Unexpected Central status response")
      const state = info.deploymentState
      log("[maven]", id, state)
      if (state === "FAILED") {
        let reason = JSON.stringify(info.errors ?? {}).slice(0, 2000)
        for (const part of [token,password,user]) reason = reason.replaceAll(part, "***")
        throw Error("Central validation failed for " + id + " " + reason)
      }
      return state
    }
    throw Error("Central status unavailable for " + id)
  }

  async function submit(mode, bytes) {
    const id = await upload(mode, bytes)
    log("[maven] Central deployment", id, "· npm run status:maven -- " + id)
    return id
  }

  // Polling is a separate CI job so a retry never repeats a successful POST.
  async function waitFor(id, mode = "publish") {
    const deadline = Date.now() + 15 * 60_000
    while (Date.now() < deadline) {
      const state = await status(id)
      if (state === "PUBLISHED") return id
      if (mode === "stage" && state === "VALIDATED") {
        log("[maven] Awaiting manual publication in https://central.sonatype.com/publishing/deployments")
        return id
      }
      await wait(5000)
    }
    throw Error("Timed out waiting for " + id + ". Check status before retrying.")
  }

  async function deploy(mode, bytes) {
    return waitFor(await submit(mode, bytes), mode)
  }

  return {deploy, status, submit, waitFor}
}
