import { relative, sep } from "node:path"
import {readFileSync} from "node:fs"

// Resolve identity at the declaration, independently of hoisting and the
// import route. Line numbers and real project paths are not nominal keys.
export function declarationOrigin(decl, root, fallback="") {
  const file=decl?.getSourceFile()
  if (!file) return fallback
  const path=file.fileName.replaceAll("\\","/")
  const marker="/node_modules/"
  const at=path.lastIndexOf(marker)
  let origin=relative(root,file.fileName).split(sep).join("/")
  if (at>=0) {
    const local=path.slice(at+marker.length), parts=local.split("/")
    const name=parts.slice(0,local.startsWith("@") ? 2 : 1).join("/")
    let version=""
    try { version=JSON.parse(readFileSync(path.slice(0,at+marker.length)+name+"/package.json","utf8")).version ?? "" }
    catch (e) { if (e.code!=="ENOENT") throw e }
    origin=name+"@"+version+local.slice(name.length)
  }
  const names=[]
  for(let n=decl;n && n!==file;n=n.parent) if(n.name) names.unshift(n.name.getText(file))
  return origin+"#"+(names.join(".") || fallback)
}
