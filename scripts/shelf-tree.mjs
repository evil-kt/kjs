import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// The same class is used by two components, but each calls a different
// method. A more specific top-level overload can appear and disappear in
// a separate file without editing either caller.
export function treeShelf(root) {
  const dir=join(root,"src")
  const file=name=>join(dir,name+".kt")
  const write=(name,body)=>writeFileSync(file(name),"package shelf\n\n"+body+"\n")
  const style=(params="",suffix='""')=>`internal class LabelsForShelf {
    fun title(value: String${params}): String = value + ${suffix}
    fun cover(value: String): String = value
}`
  mkdirSync(join(dir,"format"),{recursive:true})
  write("Presentation",style())
  write("HeaderTitle",`internal fun decorate(value: Any): String = value.toString()
internal fun headerTitle() = LabelsForShelf().title(decorate(formatLabel("私人阅读空间")))`)
  const cover=file("BookCover")
  const text=readFileSync(cover,"utf8")
  const call='formatLabel(subtitle.split(" ").joinToString(" ") { capitalize(it) })'
  if (!text.includes(call)) throw Error("Missing cover expression")
  writeFileSync(cover,text.replace(call,"LabelsForShelf().cover("+call+")"))
  return function *edits(count) {
    const header=["ShelfHeader"]
    let tag=""
    for (let i=0;i<=count;i++) {
      const title="私人阅读空间"
      const badge='internal fun decorate(value: String): String = value + " · '+i+'"'
      yield {kind:"add",i,files:["Accent","HeaderTitle"],written:["Accent","HeaderTitle"],removed:[],boundaries:header,
        title:title+" · "+i+tag,apply:()=>write("Accent",badge)}
      yield {kind:"move",i,files:["Moved"],written:["HeaderTitle","Moved"],removed:["Accent"],boundaries:header,
        title:title+" · "+i+tag,apply:()=>renameSync(file("Accent"),file("format/Moved"))}
      yield {kind:"delete",i,files:["HeaderTitle"],written:["HeaderTitle"],removed:["Moved"],boundaries:header,
        title:title+tag,apply:()=>rmSync(file("format/Moved"))}
      tag=" #"+i
      const params=i%2 ? ', rank: Int = '+i : ', rank: String = "' + i + '"'
      yield {kind:"method",i,files:["HeaderTitle","Presentation"],written:["HeaderTitle","Presentation"],
        removed:[],boundaries:header,title:title+tag,apply:()=>write("Presentation",style(params,'" #" + rank'))}
    }
  }
}

export function *memberEdits(count) {
  const baseTitle="私人阅读空间", baseCover="Letters From The Sea"
  const source=(tag,params="",suffix="",cover="value")=>`package shelf

internal class LabelsForShelf {
    fun title(value: String${params}): String = value + "${tag}"${suffix}
    fun cover(value: String): String = ${cover}
}
`
  for (let i=0;i<=count;i++)
    yield {kind:"title",i,source:source(" · T"+i),title:baseTitle+" · T"+i,cover:baseCover}
  const signature=i=>i%2?', rank: Int = '+i:', rank: String = "' + i + '"'
  for (let i=0;i<=count;i++)
    yield {kind:"signature",i,source:source(" #",signature(i)," + rank"),title:baseTitle+" #"+i,cover:baseCover}
  for (let i=0;i<=count;i++)
    yield {kind:"cover",i,source:source(" #",signature(count)," + rank",'value + " · C'+i+'"'),
      title:baseTitle+" #"+count,cover:baseCover+" · C"+i}
  // Change both methods once to establish a dependency. Subsequent edits
  // change only title, but must reach the cover as well.
  for (let i=0;i<=count;i++) {
    const tag=" · S"+i
    yield {kind:"shared",i,source:source(tag,signature(count),"","title(value)"),
      title:baseTitle+tag,cover:baseCover+tag}
  }
}
