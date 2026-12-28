// Kotlin quotes package segments independently. Keep the spelling intact for
// module lookup; projection metadata carries the unquoted package plus a type.
export const moduleSegment = /^@?[\p{L}\p{N}_][\p{L}\p{N}_-]*$/u

export function validModulePath(kind, parts) {
  return parts.length>0 && parts.every((part,index)=>moduleSegment.test(part) &&
    (!part.startsWith("@") || kind==="npm" && index===0 && parts.length>1))
}

export const validFilePackage = pkg => pkg.split("/").every(s=>/^[\p{L}\p{N}_@-][\p{L}\p{N}_.@-]*$/u.test(s))

export function projectedName(name) {
  if (typeof name!=="string") return false
  if (!name.startsWith("npm.") && name.includes("/")) {
    const split=name.lastIndexOf(".")
    return split>0 && validFilePackage(name.slice(0,split)) && /^[a-zA-Z_]\w*$/.test(name.slice(split+1))
  }
  if (!name.startsWith("npm.")) return /^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)+$/.test(name)
  const [, ...path]=name.split(".")
  const classifier=path.pop()
  return /^[a-zA-Z_]\w*$/.test(classifier) && validModulePath("npm",path)
}
