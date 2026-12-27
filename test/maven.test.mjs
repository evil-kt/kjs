import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { central } from "../scripts/maven/central.mjs"
import { checkVersion, release } from "../scripts/maven/release.mjs"
import { annotationVersion, bundleName, coordinate, version } from "../scripts/maven/publication.mjs"

test("annotations follow the CLI version after the original published pair", () => {
  assert.equal(annotationVersion("0.0.5"), "0.0.1")
  for (const next of ["0.0.6", "0.0.10", "0.1.0", "1.0.0"]) assert.equal(annotationVersion(next), next)
  const cli = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)))
  assert.equal(version, annotationVersion(cli.version))
})

const id = "10000000-1111-2222-3333-444444444444"
const credentials = {MAVEN_CENTRAL_USERNAME:"test-user", MAVEN_CENTRAL_PASSWORD:"test-password"}
const auth = "Bearer " + Buffer.from("test-user:test-password").toString("base64")
const bytes = Buffer.from("test bundle")
const state = deploymentState => Response.json({deploymentId:id, deploymentState})

function mock(...responses) {
  const sent = [], logs = []
  const client = central(credentials, {
    request:async (url, options) => {
      const req = new Request(url, options)
      sent.push(req)
      const next = responses.shift()
      if (!next) throw Error("Unexpected request")
      if (next instanceof Error) throw next
      return next
    },
    wait:async () => {}, log:(...args) => logs.push(args.join(" "))
  })
  return {client, sent, logs}
}

test("stage sends the exact bundle to Central and stops at manual approval", async () => {
  const {client,sent,logs} = mock(new Response(id + "\n",{status:201}), state("PENDING"), state("VALIDATING"), state("VALIDATED"))
  assert.equal(await client.deploy("stage",bytes), id)
  assert.equal(sent.length, 4)
  const url = new URL(sent[0].url)
  assert.equal(url.pathname, "/api/v1/publisher/upload")
  assert.equal(url.searchParams.get("name"), coordinate)
  assert.equal(url.searchParams.get("publishingType"), "USER_MANAGED")
  const form = await sent[0].formData()
  assert.deepEqual([...form.keys()], ["bundle"])
  const file = form.get("bundle")
  assert.equal(file.type, "application/octet-stream")
  assert.equal(file.name, bundleName)
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes)
  for (const req of sent) {
    assert.equal(req.method, "POST")
    assert.equal(req.redirect, "error")
    assert.equal(new URL(req.url).origin, "https://central.sonatype.com")
    assert.equal(req.headers.get("authorization"), auth)
  }
  for (const req of sent.slice(1)) {
    assert.equal(req.url, "https://central.sonatype.com/api/v1/publisher/status?id=" + id)
    assert.equal(req.body, null)
  }
  assert.ok(logs.join("").includes(id))
  assert.ok(!logs.join("").includes(auth))
})

test("automatic publishing waits for PUBLISHED and only retries status reads", async () => {
  const {client,sent} = mock(new Response(id,{status:201}), new Error("temporary"), new Response("",{status:429}),
    state("VALIDATED"), state("PUBLISHING"), state("PUBLISHED"))
  assert.equal(await client.deploy("publish", bytes), id)
  assert.equal(sent.length, 6)
  assert.equal(new URL(sent[0].url).searchParams.get("publishingType"), "AUTOMATIC")
  assert.equal(sent.filter(it => it.body).length, 1)
})

test("CI submits once, then another job can resume polling with just the deployment ID", async () => {
  const start = mock(new Response(id, {status:201}))
  assert.equal(await start.client.submit("publish", bytes), id)
  assert.equal(start.sent.length, 1)
  assert.equal(new URL(start.sent[0].url).searchParams.get("publishingType"), "AUTOMATIC")
  await assert.rejects(release(["submit",version], credentials), /GitHub Actions job outputs/)

  const failing = mock(...Array.from({length:3}, () => new Error("temporary")))
  await assert.rejects(failing.client.waitFor(id), /status unavailable/)
  const retry = mock(state("PUBLISHING"), state("PUBLISHED"))
  assert.equal(await retry.client.waitFor(id), id)
  for (const req of [...failing.sent,...retry.sent]) {
    assert.equal(req.url, "https://central.sonatype.com/api/v1/publisher/status?id=" + id)
    assert.equal(req.body, null)
  }
})

test("upload uncertainty never replays a write or leaks authentication", async () => {
  for (const response of [new Error(auth), new Response(auth,{status:403}), new Response("bad id",{status:201})]) {
    const {client,sent} = mock(response)
    await assert.rejects(client.deploy("stage",bytes), err =>
      err.message.includes("Check Central Portal") && !err.message.includes(auth))
    assert.equal(sent.length,1)
  }
})

test("failure, unknown state and mismatched deployment are not successful", async () => {
  const failed = Response.json({deploymentId:id, deploymentState:"FAILED",
    errors:{pom:["missing developer", auth, "test-password"]}})
  await assert.rejects(mock(failed).client.status(id), err =>
    err.message.includes("missing developer") && !/test-password/.test(err.message) && !err.message.includes(auth))
  for (const response of [state("UNRECOGNIZED"), Response.json({deploymentId:"other",deploymentState:"PUBLISHED"}), new Response("bad json")])
    await assert.rejects(mock(response).client.status(id), /Unexpected Central status/)
  await assert.rejects(mock().client.status("../bad"), /deployment ID/)
})

test("only explicit versions and approved workflow targets can sign or publish", async () => {
  const ci = {GITHUB_ACTIONS:"true", GITHUB_REPOSITORY:"evil-kt/kjs", GITHUB_REF:"refs/heads/master",
    GITHUB_EVENT_NAME:"workflow_dispatch", MAVEN_VERIFIED_SHA256:"0".repeat(64)}
  checkVersion(version, ci)
  checkVersion(version, {})
  for (const override of [{GITHUB_REF:"refs/heads/topic"}, {GITHUB_REPOSITORY:"other/fork"},
    {GITHUB_EVENT_NAME:"pull_request"}, {MAVEN_VERIFIED_SHA256:""}]) {
    assert.throws(() => checkVersion(version, {...ci,...override}), /verified manual workflow/)
  }
  for (const mode of ["stage","publish","sign"]) {
    await assert.rejects(release([mode], {}), /Expected/)
    await assert.rejects(release([mode,"wrong"], {}), /exact annotations version/)
  }
  await assert.rejects(release(["stage",version], {}), /token pair/)
  await assert.rejects(release(["other",version], {}), /Expected/)
})
