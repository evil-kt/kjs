package dev.kjs.query

import org.jetbrains.kotlin.KtSourceElement
import org.jetbrains.kotlin.KtNodeTypes
import org.jetbrains.kotlin.fir.symbols.impl.FirCallableSymbol
import org.jetbrains.kotlin.diagnostics.*
import org.jetbrains.kotlin.fir.types.*

// Primitive properties such as postal.code still have Kotlin String/Int
// types. Mark only the immediate access, never a saved variable, an IR
// symbol or a PSI object. This attribute has no effect on assignability.
private object ProjectedMember: ConeAttribute<ProjectedMember>() {
    override val key get() = ProjectedMember::class
    override val keepInInferredDeclarationType get() = false
    override fun union(other:ProjectedMember?) = other
    override fun intersect(other:ProjectedMember?) = other
    override fun add(other:ProjectedMember?) = this
    override fun isSubtypeOf(other:ProjectedMember?) = true
    override fun toString() = "JS property"
}

internal fun ConeKotlinType.asProjectedMember(): ConeKotlinType =
    if (this is ConeDynamicType) this else withAttributes(attributes.add(ProjectedMember))

// Reading a diagnostic cannot trigger member expansion or checker queries.
// Bound the output for wide and recursive anonymous records.
internal class TsSummary(private val registry:TypeProjection) {
    private var remaining = 18
    private val active = mutableSetOf<String>()
    fun type(value:TsType) = render(value,0).take(120)
    fun record(id:String):String? {
        val row = registry.rows[id] ?: registry.diagnosticOutlines[id] ?: return null
        return fields(row,id,0)
    }
    private fun fields(row:TsType, id:String, depth:Int):String {
        if (depth>=3 || remaining<=0 || !active.add(id)) return "{ … }"
        try {
            val fields = mutableListOf<String>()
            for (f in row.parts) {
                if (--remaining<0 || fields.size>=6) { fields.add("…"); break }
                val optional = if (f.optional) "?" else ""
                val modifier = if (f.kind=="val" || f.kind=="val?") "readonly " else ""
                val type = when(f.kind) {
                    "pending" -> "…"
                    "operator","operation","remoteMethod" -> "function"
                    else -> f.parts.firstOrNull()?.let { render(it,depth+1) } ?: "…"
                }
                fields.add(modifier + f.text.take(42) + optional + ": " + type)
            }
            return fields.joinToString(", ","{ "," }")
        } finally { active.remove(id) }
    }
    private fun render(t:TsType, depth:Int):String {
        if (depth>5 || remaining<=0) return "…"
        return when(t.kind) {
            "shape" -> registry.named.label(t.text) ?: (registry.rows[t.text] ?: registry.diagnosticOutlines[t.text])
                ?.let { fields(it,t.text,depth) } ?: "{ … }"
            "array", "readonlyArray" -> "Array<" + (if (t.kind=="readonlyArray" && !t.fixedArray) "out " else "") + render(t[0],depth+1) + ">"
            "jsMap","readonlyMap","jsSet","readonlySet" ->
                t.parts.joinToString(", ",t.collectionName()+"<",">") { render(it,depth+1) }
            "nullable" -> render(t[0],depth+1)+"?"
            "promise","promiseLike","asyncIterable","iterable","iterator","iterableIterator" -> t.containerClass().shortClassName.asString()+"<"+render(t.only,depth+1)+">"
            "union" -> t.parts.joinToString(" | ",limit=3) { render(it,depth+1) }
            "function" -> t.parts.dropLast(1).joinToString(", ","(",")",limit=3) { render(it,depth+1) } + " -> " + render(t.parts.last(),depth+1)
            "kotlin" -> t.text.substringAfterLast('.')
            "string","text" -> "String"
            "int" -> "Int"
            "boolean","bool" -> "Boolean"
            "number","numeric" -> "Double"
            "unknown" -> "Any?"
            "void" -> "Unit"
            "never" -> "Nothing"
            "null","undefined","dynamic","any" -> t.kind
            else -> "…"
        }
    }
}

internal fun TsView.summary() = TsSummary(registry).record(id)?.let {
    if (it.length>300) it.take(296)+" … }" else it
}

// A bounded preview can show the same prefix on both sides. Search the
// already materialized rows for a concrete difference, without expanding
// unknown siblings or treating a diagnostic hint as a type proof.
internal fun fieldMismatch(expected:TsView, actual:TsView):String? {
    if (expected.registry!==actual.registry || expected.id==actual.id) return null
    val registry = expected.registry
    val ops = TypeOperations(registry.plan,registry.rows)
    val visited = mutableSetOf<Pair<String,String>>()
    var budget = 1024
    fun compare(left:String,right:String,prefix:String,depth:Int):String? {
        if (depth>6 || !visited.add(left to right)) return null
        val required = registry.rows[left]?.parts ?: return null
        val fields = registry.rows[right]?.parts?.associateBy { it.text } ?: return null
        for (field in required) {
            if (--budget<0) return null
            if (field.kind !in setOf("val","var","val?","var?")) continue
            val key = prefix+field.text
            val value = fields[field.text]
            val want=field[0]
            if (value==null) {
                if (field.optional) continue
                return "$key: expected "+TsSummary(registry).type(want)+", property missing"
            }
            if (value.kind !in setOf("val","var","val?","var?")) continue
            if (field.writable && !value.writable) return "$key: expected writable, actual readonly"
            if (!field.optional && value.optional) return "$key: expected required, actual optional"
            val got=value[0]
            if (want==got) continue
            if (want.kind=="shape" && got.kind=="shape") {
                compare(want.text,got.text,"$key.",depth+1)?.let { return it }
            }
            if (try { !ops.assignable(got,want) } catch (_:NoRule) { false })
                return "$key: expected "+TsSummary(registry).type(want)+", actual "+TsSummary(registry).type(got)
        }
        return null
    }
    return compare(expected.id,actual.id,"",0)
}

// 2.4 supplies ConeKotlinType directly. 2.5 wraps it in ConeReceiverInfo,
// a class absent from the 2.4 compiler used to build the same sources.
private val receiverType by lazy {
    try { Class.forName("org.jetbrains.kotlin.fir.types.ConeReceiverInfo").getMethod("getType") }
    catch (_:ReflectiveOperationException) { null }
}

internal fun ConeKotlinType.isProjected()=attributes[TsView::class]!=null || attributes[ProjectedMember::class]!=null
internal fun ConeKotlinType.diagnosticName(depth:Int=0):String {
    if (depth>3) return "…"
    val view = attributes[TsView::class]
    val label = view?.registry?.named?.label(view.id) ?: view?.summary() ?: classId?.shortClassName?.asString() ?: "*"
    val args = if (typeArguments.isEmpty() || view!=null) "" else
        typeArguments.joinToString(", ","<",">",limit=4) { it.type?.diagnosticName(depth+1) ?: "*" }
    return label+args+(if (isMarkedNullable) "?" else "")
}

private val projectedErrors = setOf(
    "UNRESOLVED_REFERENCE","UNRESOLVED_REFERENCE_WRONG_RECEIVER",
    "ASSIGNMENT_TYPE_MISMATCH","INITIALIZER_TYPE_MISMATCH","TYPE_MISMATCH",
    "RETURN_TYPE_MISMATCH","ARGUMENT_TYPE_MISMATCH","VAL_REASSIGNMENT",
    "UNSAFE_CALL","UNSAFE_IMPLICIT_INVOKE_CALL"
)
private const val ident = """(?:[\p{L}_][\p{L}\p{N}_]*|`[\p{L}\p{N}_$-]+`)"""
private val pathPattern = Regex("""$ident(?:(?:\?\.|\.)$ident|!!|\(\)|\[(?:\d+|$ident|"$ident")\]){0,24}""")
private val assignOp = Regex("""(?<![!<>=])(?:[+*/%-]?=)(?!=)""")
private val localName = Regex("""(?:val|var)\s+($ident)\b""")

// Use the syntax node from the existing compiler diagnostic. Source text
// can include a whole declaration or block. Only copy simple access paths,
// never a literal, comment, initializer body or arbitrary call arguments.
internal fun KtSourceElement.diagnosticPath(initializer:Boolean=false,assignment:Boolean=false):String? {
    val tree=treeStructure
    var node=lighterASTNode
    for (i in 0..24) {
        val parent = tree.getParent(node) ?: break
        if (parent.endOffset-parent.startOffset>768) break
        if (parent.tokenType==KtNodeTypes.DOT_QUALIFIED_EXPRESSION ||
            parent.tokenType==KtNodeTypes.SAFE_ACCESS_EXPRESSION) {
            if (node.endOffset!=parent.endOffset) break
            node=parent
        } else if (assignment && parent.tokenType==KtNodeTypes.BINARY_EXPRESSION ||
                   initializer && parent.tokenType==KtNodeTypes.PROPERTY) {
            node=parent
            break
        } else break
    }
    if (node.endOffset-node.startOffset !in 1..768) return null
    val text=tree.toString(node).toString()
    fun path(raw:String):String? {
        val token=raw.trim().removePrefix("return ").trim()
        return token.takeIf { it.length<=180 && it !in setOf("true","false","null") && pathPattern.matches(it) }
    }
    if (node.tokenType==KtNodeTypes.BINARY_EXPRESSION || node.tokenType==KtNodeTypes.PROPERTY) {
        val op=assignOp.find(text) ?: return null
        val left = text.substring(0,op.range.first)
        val target = if (node.tokenType==KtNodeTypes.PROPERTY) localName.find(left)?.groupValues?.get(1) else path(left)
        val value = path(text.substring(op.range.last+1))
        return if (target!=null && value!=null && target!=value) "$target ← $value" else target ?: value
    }
    return path(text)
}

// Preserve K2's diagnostic factory, range and original expected/actual
// ordering. Normal Kotlin diagnostics are returned byte-for-byte unchanged.
internal fun diagnosticWithPath(original:String, diagnostic:KtDiagnostic):String {
    if (diagnostic !is KtDiagnosticWithSource || diagnostic.factoryName !in projectedErrors) return original
    val first = when (diagnostic) {
        is KtDiagnosticWithParameters3<*,*,*> -> diagnostic.a
        is KtDiagnosticWithParameters4<*,*,*,*> -> diagnostic.a
        else -> null
    }
    val second = when (diagnostic) {
        is KtDiagnosticWithParameters3<*,*,*> -> diagnostic.b
        is KtDiagnosticWithParameters4<*,*,*,*> -> diagnostic.b
        else -> null
    }
    val resize = if (first is ConeKotlinType && first.attributes[JsResizable::class]!=null &&
        second is ConeKotlinType && second.classId==arrayId && second.attributes[JsResizable::class]==null)
        "TS2322 Kotlin Array has fixed length. Expected resizable JS ${first.diagnosticName()}, actual fixed Kotlin ${second.diagnosticName()}."
        else null
    fun related(arg:Any?):Boolean = when (arg) {
        is ConeKotlinType -> arg.attributes[TsView::class]!=null || arg.attributes[ProjectedMember::class]!=null
        is FirCallableSymbol<*> -> arg.rowKeyOrNull()!=null
        else -> if (diagnostic.factoryName=="UNRESOLVED_REFERENCE" && receiverType?.declaringClass?.isInstance(arg)==true)
            related(receiverType?.invoke(arg) as? ConeKotlinType) else false
    }
    val projected = when (diagnostic) {
        is KtDiagnosticWithParameters1<*> -> related(diagnostic.a)
        is KtDiagnosticWithParameters2<*,*> -> related(diagnostic.a) || related(diagnostic.b)
        is KtDiagnosticWithParameters3<*,*,*> -> related(diagnostic.a) || related(diagnostic.b) || related(diagnostic.c)
        is KtDiagnosticWithParameters4<*,*,*,*> -> related(diagnostic.a) || related(diagnostic.b)
        else -> false
    }
    if (!projected && resize==null) return original
    val source = diagnostic.element as? KtSourceElement ?: return original
    val expected = (first as? ConeKotlinType)?.attributes?.get(TsView::class)
    val actual = (second as? ConeKotlinType)?.attributes?.get(TsView::class)
    val difference = if (expected!=null && actual!=null && diagnostic.factoryName.endsWith("TYPE_MISMATCH") &&
        ("…" in original || first.diagnosticName()==second.diagnosticName())) fieldMismatch(expected,actual) else null
    val message = resize ?: difference?.let { "$original $it." } ?: original
    val path=source.diagnosticPath(initializer=diagnostic.factoryName=="INITIALIZER_TYPE_MISMATCH",
        assignment=diagnostic.factoryName=="ASSIGNMENT_TYPE_MISMATCH") ?: return message
    return "$message [$path]"
}

internal fun String.atJsSource(source:KtSourceElement?, assignment:Boolean=false):String {
    val path = source?.diagnosticPath(assignment=assignment) ?: return this
    return "$this [$path]"
}
