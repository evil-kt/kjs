import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { zipSync, unzipSync, strToU8 } from "fflate"
import { kmrClass, kmrFiles, kmrJar, kmrStamp, kmrVersion } from "../tool/kmr.mjs"

// Build-side only. The published CLI and the IDEA ZIP must work without ~/.m2.
export function prepareKmr(repo = process.env.KJS_MAVEN_LOCAL ?? join(homedir(),".m2/repository")) {
  const files = {[kmrStamp]:strToU8(kmrVersion)}
  for (const module of ["type","compiler","ide","k2"]) {
    const id = "kmr-"+module
    const path = join(repo,"com/evil-kt/kmr",id,kmrVersion,id+"-"+kmrVersion+".jar")
    if (!existsSync(path))
      throw Error("Missing "+path+". Run ./gradlew publishToMavenLocal in the KMR experiment worktree.")
    for (const [entry,bytes] of Object.entries(unzipSync(readFileSync(path)))) {
      if (!kmrClass.test(entry)) continue
      if (!entry.startsWith("dev/evilkt/kmr/"+module+"/") || Object.hasOwn(files,entry))
        throw Error("Conflicting KMR class "+entry)
      files[entry]=bytes
    }
  }
  const jar = resolve(import.meta.dirname,"..",kmrJar)
  const bytes = Buffer.from(zipSync(files,{mtime:new Date(2000,0,1)}))
  kmrFiles(bytes)
  if (existsSync(jar) && bytes.equals(readFileSync(jar))) return
  mkdirSync(dirname(jar), {recursive:true})
  const temp = jar+"."+randomUUID()
  try { writeFileSync(temp,bytes); renameSync(temp,jar) }
  finally { rmSync(temp,{force:true}) }
  console.log("[kmr] assembled",kmrVersion,bytes.length,"bytes from Maven Local")
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) prepareKmr()
