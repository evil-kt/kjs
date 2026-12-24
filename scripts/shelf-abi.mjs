// Each phase changes one existing .kt file. Keep the same Vite application
// alive across the whole sequence, so changes also exercise the updated graph.
export function *shelfAbiEdits(count, includePublic=false) {
  const owner = "Labels", title = "HeaderTitle"
  const header = ["ShelfHeader"], both = ["BookCover","ShelfHeader"]
  const helpers = []
  const source = (name,params="",end="") => `package shelf

internal fun formatLabel(text: String${params}): String = ${name}(text)${end}
${helpers.join("\n")}
`
  for (let i=0;i<=count;i++) {
    helpers.push(`internal fun decorate${i}(s: String): String = s.trim() + " · ${i}"`)
    yield {kind:"add",i,member:owner,code:source("decorate"+i),files:[owner],outputs:[owner],boundaries:both,
      title:"私人阅读空间 · "+i,cover:"Letters From The Sea · "+i}
  }
  for (let i=0;i<=count;i++) {
    // From the second iteration onwards the function body is byte-identical.
    const op = i%2 ? "lowercase" : "uppercase"
    yield {kind:"import",i,member:title,code:`package shelf
import kotlin.text.${op} as adjust

internal fun headerTitle() = formatLabel("Edition".adjust())
`,files:[title],outputs:[title],boundaries:header,
      title:(i%2?"edition":"EDITION")+" · "+count,cover:"Letters From The Sea · "+count}
  }
  for (let i=0;i<=count;i++) {
    // The provider already has the declaration, but its previous JS has
    // no public cross-file binding for it. Only the consumer needs FIR.
    yield {kind:"link",i,member:title,code:`package shelf
import shelf.decorate${i} as decorate

internal fun headerTitle() = decorate(formatLabel("Edition"))
`,files:[title],outputs:[title,owner],boundaries:both,
      title:"Edition · "+count+" · "+i,cover:"Letters From The Sea · "+count}
  }
  for (let i=0;i<=count;i++) {
    const params = i%2 ? ', suffix: String = "!", rank: Int = '+i : ', rank: Int = '+i
    yield {kind:"signature",i,member:owner,code:source("decorate"+count,params,i%2?' + suffix + rank':' + "#" + rank'),
      files:[owner,"BookCover",title],outputs:[owner,"BookCover",title],boundaries:both,
      title:"Edition · "+count+(i%2?"!":"#")+i+" · "+count,cover:"Letters From The Sea · "+count+(i%2?"!":"#")+i}
  }
  if (includePublic) for (let i=0;i<=count;i++) {
    const parameter = i%2 ? 'String = "' + i + '"' : "Int = "+i
    yield {kind:"export",i,member:"WindowTitle",code:`@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package shelf

@JsExport
fun pageTitle(rank: ${parameter}): String = "拾页 · " + rank
`,files:["WindowTitle"],outputs:["WindowTitle","WindowTitle.export"],boundaries:["WindowTitle.export"],
      title:"Edition · "+count+(count%2?"!":"#")+count+" · "+count,
      cover:"Letters From The Sea · "+count+(count%2?"!":"#")+count,window:"拾页 · "+i}
  }
}
