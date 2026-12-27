import { appendFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { bundleName, coordinate, digest, output, readPublication, repository, version } from "./publication.mjs"
import { central } from "./central.mjs"
import { signPublication } from "./sign.mjs"

export function checkVersion(expected, env) {
  if (expected !== version) throw Error("Specify the exact annotations version: " + version)
  if (env.GITHUB_ACTIONS === "true" && (env.GITHUB_REPOSITORY !== "evil-kt/kjs" ||
      env.GITHUB_REF !== "refs/heads/master" || env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      !/^[0-9a-f]{64}$/.test(env.MAVEN_VERIFIED_SHA256 ?? ""))) {
    throw Error("Use the verified manual workflow on evil-kt/kjs master")
  }
}

export async function release(args, env, transport) {
  const [mode, value] = args
  if (mode === "status" && args.length === 2) return central(env, transport).status(value)
  if (mode === "wait" && args.length === 2) return central(env, transport).waitFor(value)
  if (args.length !== 2 || !["sign","stage","publish","submit"].includes(mode))
    throw Error("Expected sign|stage|publish|submit <version> or status|wait <deployment-id>")
  checkVersion(value, env)
  if (mode === "submit" && (env.GITHUB_ACTIONS !== "true" || !env.GITHUB_OUTPUT))
    throw Error("Separate submission requires GitHub Actions job outputs")
  const portal = mode === "sign" ? null : central(env, transport)
  const published = readPublication(repository, env.MAVEN_VERIFIED_SHA256)
  const bytes = signPublication(published, env)
  console.log("[maven] Signed and verified", coordinate, bundleName, digest(bytes))
  if (mode === "submit") {
    const id = await portal.submit("publish", bytes)
    appendFileSync(env.GITHUB_OUTPUT, "deployment_id=" + id + "\n")
    return
  }
  writeFileSync(join(output, bundleName), bytes)
  writeFileSync(join(output, bundleName + ".sha256"), digest(bytes) + "  " + bundleName + "\n")
  if (portal) return portal.deploy(mode, bytes)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await release(process.argv.slice(2), process.env)
  } catch (error) {
    console.error("[maven]", error.message)
    process.exitCode = 1
  }
}
