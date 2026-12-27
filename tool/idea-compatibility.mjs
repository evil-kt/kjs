import { version as typeIR } from "./type-ir.mjs"

const names = /^[a-z][a-z0-9-]{0,79}$/
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function validList(value) {
  return Array.isArray(value) && value.every(s=>typeof s==="string" && names.test(s))
}

// Both archives are released under the same tag. The minimum host can stay
// at an earlier release while the bridge, language ABI and type IR are stable.
export function validateIdeaManifest(pkg) {
  const spec=pkg.kjsIdea
  if (spec?.protocol!==2 || spec.language!==1 || spec.typeIR!==typeIR)
    throw Error("Invalid kjs IDEA protocol, language ABI or type IR")
  if (typeof spec.minPluginVersion!=="string" || !stable.test(spec.minPluginVersion))
    throw Error("Invalid minimum kjs IDEA plugin version")
  const {required,optional}=spec.capabilities ?? {}
  if (!validList(required) || !validList(optional) || !required.includes("project-language-runtime") ||
      new Set([...required,...optional]).size!==required.length+optional.length)
    throw Error("Invalid kjs IDEA capabilities")
  return spec
}

export function checkReleaseCompatibility(pkg) {
  const spec=validateIdeaManifest(pkg)
  if (!stable.test(pkg.version)) throw Error("Expected a stable kjs version")
  const release=pkg.version.split(".").map(BigInt)
  const order=spec.minPluginVersion.split(".").map((n,i)=>BigInt(n)-release[i]).find(d=>d!==0n)
  if (order>0n) throw Error("Minimum plugin version exceeds the bundled IDEA version")
}

// The host performs preflight before starting any project code. Echo the
// complete requirements to catch an in-place package replacement at startup.
export function negotiateIdea(pkg, offered) {
  const requirements=validateIdeaManifest(pkg)
  const {required,optional}=requirements.capabilities
  if (!validList(offered) || required.some(id=>!offered.includes(id)))
    throw Error("IDEA host does not provide all required kjs capabilities")
  return {requirements, capabilities:[...required,...optional.filter(id=>offered.includes(id))]}
}
