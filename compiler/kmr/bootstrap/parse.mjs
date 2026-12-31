// Preserve the scanner's token indices and the parser's marker indices when
// crossing between two Kotlin runtimes. Neither side relies on a JS class name.
import { KtNodeTypes, KtTokens, parseKotlin } from "./parser.mjs"
import { call } from "./syntax/api.mjs"

const ids = new Map()
function typeId(type) {
  if (ids.has(type)) return ids.get(type)
  const id = KtTokens.getElementTypeId(type) || -KtNodeTypes.getElementTypeId(type)
  // The three platform sentinels have no Kotlin grammar id.
  const key = id || String(type)
  ids.set(type,key)
  return key
}

export function parseSource(text) {
  const {tree,errors} = parseKotlin(text)
  const root = tree.getRoot()
  const count = call("TokenList","<get-tokenCount>",tree.tokens,[])
  const starts = new Int32Array(count+1)
  const tokens = new Array(count)
  for (let i=0;i<count;i++) {
    starts[i] = call("TokenList","getTokenStart",tree.tokens,[i])
    tokens[i] = typeId(call("TokenList","getTokenType",tree.tokens,[i]))
  }
  starts[count] = text.length
  const n = root.index
  const parents = new Int32Array(n).fill(n)
  const tokenParents = new Int32Array(count).fill(n)
  const types = new Array(n+1).fill(null)
  const from = new Int32Array(n)
  const to = new Int32Array(n)
  const children = new Array(n+1).fill(null)
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()
    const i = node.index
    types[i] = typeId(tree.getType(node))
    if (i !== n) {
      from[i] = tree.getStartOffset(node)
      to[i] = tree.getEndOffset(node)
    }
    const indices = []
    for (const child of tree.getChildren(node)) {
      const j = child.index
      indices.push(j)
      if (j < 0) tokenParents[-j-1]=i
      else { parents[j]=i; pending.push(child) }
    }
    children[i] = indices
  }
  return {tokens,starts,parents,tokenParents,types,children,from,to,
    errors:errors.map(e=>[e.start,e.end,e.message])}
}
