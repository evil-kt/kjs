import ts from "typescript"

// Applied only to Kotlin's own pinned ES2015 stdlib output, before npm pack.
// Leave the ES export table and compiler-generated member names intact.
const pure = "/* @__PURE__ */ "
const metadata = /^initMetadataFor(?:Class|Interface|Companion|Object)$/
const es2015 = new Set([
  "ArrayBuffer.isView", "String.prototype.startsWith", "String.prototype.endsWith",
  ...["imul","acosh","asinh","atanh","clz32","cosh","expm1","hypot","log10","log1p","log2","sign","sinh","tanh","trunc"]
    .map(name => "Math." + name)
])

function check(condition, message) {
  if (!condition) throw Error("Unsupported Kotlin/JS stdlib output: " + message)
}

function unwrap(expr) {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression
  return expr
}

// Drop only a single feature guard for a builtin guaranteed by this target.
// In particular globalThis and the multi-step typed array shims stay live.
function redundantPolyfill(expr) {
  const call = unwrap(expr)
  if (!ts.isCallExpression(call) || call.arguments.length) return false
  const fn = unwrap(call.expression)
  if (!ts.isArrowFunction(fn) || !ts.isBlock(fn.body) || fn.body.statements.length !== 1) return false
  const [guard] = fn.body.statements
  if (!ts.isIfStatement(guard) || guard.elseStatement) return false
  const test = guard.expression
  return ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
    ts.isTypeOfExpression(test.left) && ts.isStringLiteral(test.right) && test.right.text === "undefined" &&
    es2015.has(test.left.expression.getText())
}

// (x | 0) === x proves that this operand is already a signed int. Returning
// the bitwise result also normalizes -0. The general Number conversion has
// to handle boxed Long, which would pull arithmetic and ranges into hashing.
function integerFastPath(stmt) {
  if (!ts.isIfStatement(stmt) || !ts.isBlock(stmt.thenStatement) || stmt.thenStatement.statements.length !== 1) return
  const test = stmt.expression
  if (!ts.isBinaryExpression(test) || test.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return
  const cast = unwrap(test.left)
  if (!ts.isBinaryExpression(cast) || cast.operatorToken.kind !== ts.SyntaxKind.BarToken ||
      !ts.isNumericLiteral(cast.right) || cast.right.text !== "0" || !ts.isIdentifier(cast.left)) return
  const same = n => ts.isIdentifier(n) && n.text === cast.left.text
  const [ret] = stmt.thenStatement.statements
  if (!same(test.right) || !ts.isReturnStatement(ret) || !ret.expression) return
  const call = ret.expression
  if (ts.isCallExpression(call) && ts.isIdentifier(call.expression) && call.expression.text === "numberToInt" &&
      call.arguments.length === 1 && same(call.arguments[0])) return [call, cast.getText()]
}

function effectOwner(expr) {
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && metadata.test(expr.expression.text) &&
      ts.isIdentifier(expr.arguments[0])) return expr.arguments[0].text
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(expr.left) && ts.isIdentifier(expr.right)) {
    const target = expr.left.expression
    if (ts.isCallExpression(target) && target.expression.getText() === "protoOf" &&
        target.arguments.length === 1 && ts.isIdentifier(target.arguments[0])) return target.arguments[0].text
  }
}

function plainAllocation(call, classes) {
  const prop = call.expression
  if (!ts.isPropertyAccessExpression(prop) || !ts.isIdentifier(prop.expression) || call.arguments.length) return false
  const method = classes.get(prop.expression.text)?.members.find(m => m.name?.text === prop.name.text)
  if (!method?.body || method.body.statements.length !== 1) return false
  const [stmt] = method.body.statements
  return ts.isReturnStatement(stmt) && stmt.expression?.getText() === "createThis(this, $box)"
}

// The first Char/Long constant also initializes the companion and its state.
// Model all three outputs as consumers of one initializer. An array
// destructuring declaration would itself be effectful (iterator protocol).
function companionInit(kind, name, value, variables) {
  const instance = kind + "$Companion$instance", state = kind + "$static_init_state"
  const get = "__kjsInit" + kind
  check(variables.has(instance) && variables.has(state) && !variables.has(get), "companion " + kind)
  return `const ${get} = ${pure}(() => {
  const values = [${value}, ${instance}, ${state}];
  return i => values[i];
})();
var ${name} = ${pure}${get}(0);
var ${instance} = ${pure}${get}(1);
var ${state} = ${pure}${get}(2);`
}

export function treeShakeableStdlib(source) {
  const file = ts.createSourceFile("stdlib.mjs",source,ts.ScriptTarget.Latest,true)
  check(!file.parseDiagnostics.length,"parse error")
  const changes = []
  const replace = (s,text) => changes.push([s.getStart(file),s.end,text])
  const classes = new Map(), effects = new Map(), variables = new Map(), assigned = new Set()
  const companions = new Set()
  let fastPaths = 0, polyfills = 0, owner
  for (const s of file.statements) {
    if (ts.isClassDeclaration(s)) {
      check(s.name && !s.members.some(m => ts.isClassStaticBlockDeclaration(m) || m.initializer ||
        (m.name && ts.isComputedPropertyName(m.name))), "effectful class declaration")
      classes.set(s.name.text,s)
    } else if (ts.isVariableStatement(s)) {
      const decls = s.declarationList.declarations
      if (decls.length === 1 && !decls[0].initializer && ts.isIdentifier(decls[0].name)) variables.set(decls[0].name.text,s)
    } else if (ts.isFunctionDeclaration(s) && s.body) {
      for (const stmt of s.body.statements) {
        const edit = integerFastPath(stmt)
        if (edit) { replace(...edit); fastPaths++ }
      }
    } else if (ts.isExpressionStatement(s)) {
      const expr = s.expression
      if (!classes.size) {
        if (redundantPolyfill(expr)) { replace(s,""); polyfills++ }
        continue
      }
      // Exported collection interfaces have static conversion helpers.
      // Emit each fresh namespace as a single object literal so an external
      // bundler can see that initialization has no unrelated side effects.
      if (ts.isBinaryExpression(expr) && expr.operatorToken.kind===ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(expr.left) && ts.isIdentifier(expr.left.expression) &&
          /^Kt(?:Mutable)?(?:List|Map|Set)_\d+$/.test(expr.left.expression.text) &&
          /^fromJs(?:Array|Map|Set)$/.test(expr.left.name.text) && ts.isIdentifier(expr.right)) {
        const previous=file.statements[file.statements.indexOf(s)-1]
        const decls=previous && ts.isVariableStatement(previous) && previous.declarationList.declarations
        const init=decls && decls.length===1 && decls[0].initializer
        check(init && ts.isObjectLiteralExpression(init) && !init.properties.length &&
          decls[0].name.getText(file)===expr.left.expression.text,"collection namespace initializer")
        replace(init,"{ "+expr.left.name.text+": "+expr.right.text+" }")
        replace(s,"")
        continue
      }
      const key = effectOwner(expr)
      if (key) {
        check(classes.has(key) && !assigned.size, "metadata owner " + key)
        if (key !== owner) {
          check(!effects.has(key),"non-contiguous initialization for " + key)
          effects.set(key,[])
          owner = key
        }
        effects.get(key).push(s.getText(file))
        replace(s,"")
        continue
      }
      check(ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(expr.left),"unexpected statement: " + s.getText(file).slice(0,80))
      const name = expr.left.text, rhs = expr.right
      check(variables.has(name) && !assigned.has(name),"initializer for " + name)
      assigned.add(name)
      // 'var' keeps the original hoisting and the assignment stays at its
      // original position. Unknown calls remain effectful.
      replace(variables.get(name),"")
      let value = rhs.getText(file)
      if (ts.isCallExpression(rhs)) {
        const callee = rhs.expression.getText()
        const kind = /^Long\.new_kotlin_Long_/.test(callee) ? "Long" :
          /^Char\$__init__impl__/.test(callee) ? "Char" : null
        if (kind && !companions.has(kind)) {
          check(assigned.has(kind + "$static_init_state"),"out-of-order " + kind + " initializer")
          companions.add(kind)
          replace(s,companionInit(kind,name,value,variables))
          continue
        }
        if (kind || plainAllocation(rhs,classes) || callee === "fromInt" || callee === "makeToStringTable")
          value = pure + value
      }
      replace(s,"var " + name + " = " + value + ";")
    }
  }

  // Each metadata call writes to its own class. Keep prototype additions
  // before interface mixins and retain the compiler's topological order.
  const order = [...effects.keys()]
  check(classes.size && classes.size === order.length,"incomplete class metadata")
  let i = 0
  for (const [name,decl] of classes) {
    check(order[i++] === name, "metadata order differs for " + name)
    const body = effects.get(name).join("\n")
    replace(decl,`const ${name} = ${pure}(() => {
${decl.getText(file)}
${body}
return ${name};
})();`)
  }
  const parts = []
  let at = 0
  for (const [start,end,replacement] of changes.sort((a,b) => a[0]-b[0])) {
    check(start >= at, "overlapping transformations")
    parts.push(source.slice(at,start),replacement)
    at = end
  }
  parts.push(source.slice(at))
  // PER_FILE imports the same compiler IDs, but class references are
  // zero-argument accessors. Only the compiler aliases need this adapter.
  const getters = []
  for (const stmt of file.statements) {
    if (!ts.isExportDeclaration(stmt) || !stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) continue
    for (const {name,propertyName} of stmt.exportClause.elements) {
      if (propertyName && classes.has(propertyName.text) && name.text !== propertyName.text) getters.push(name.text)
    }
  }
  return {code:parts.join(""),getters,stats:{classes:classes.size,initializers:assigned.size,fastPaths,polyfills}}
}
