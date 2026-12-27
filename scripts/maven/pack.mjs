import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { mavenArtifact } from "../../lib/toolchain.js"
import { compileKotlin } from "../../lib/kotlin.js"
import { coordinate, klibName, lock, name, output, publication, repository, root, source } from "./publication.mjs"

// The annotations must remain readable by older KMP consumers. Only this
// compiler invocation uses the older Kotlin distribution and its stock stdlib.
export async function compile(files, module, libraries = []) {
  const paths = await Promise.all(Object.entries(lock.files).map(([id, hash]) => mavenArtifact(id, hash)))
  const stdlib = paths.find(p => p.endsWith(".klib"))
  assert.ok(stdlib?.endsWith("kotlin-stdlib-js-" + lock.kotlin + ".klib"))
  const level = lock.kotlin.split(".").slice(0,2).join(".")
  const tools = {
    java:process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin/java") : "java",
    compiler:paths.filter(p => p.endsWith(".jar")), kotlinVersion:lock.kotlin,
    stdlib, includeStdlib:true, libraries, friends:[], compilerPluginOptions:{},
    compilerOptions:{languageVersion:level, apiVersion:level, freeCompilerArgs:[
      "-Xir-produce-klib-file", "-Xir-module-name=" + module, "-Xklib-relative-path-base=" + root
    ]}
  }
  const work = mkdtempSync(join(tmpdir(), "kjs-annotations-"))
  try {
    await compileKotlin(files, name, work, work, undefined, undefined, {tools, kind:"check"})
    return readFileSync(join(work, "klib", name + ".klib"))
  } finally {
    rmSync(work, {recursive:true, force:true})
  }
}

export async function pack() {
  const {files, hash} = publication(await compile([source], klibName))
  mkdirSync(output, {recursive:true})
  const stage = mkdtempSync(join(output, "prepare-"))
  try {
    for (const [key, data] of Object.entries(files)) {
      const dest = join(stage, key)
      mkdirSync(dirname(dest), {recursive:true})
      writeFileSync(dest, data)
    }
    rmSync(repository, {recursive:true, force:true})
    renameSync(stage, repository)
    writeFileSync(join(output, "repository.sha256"), hash + "\n")
    console.log("[maven]", coordinate, "Kotlin/JS", lock.kotlin, repository, hash)
  } finally {
    rmSync(stage, {recursive:true, force:true})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await pack()
