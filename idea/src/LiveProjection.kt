@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")
package dev.kjs.query

import com.google.gson.JsonPrimitive
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.annotations.KaAnnotationValue
import org.jetbrains.kotlin.analysis.api.types.KaClassType
import org.jetbrains.kotlin.analysis.api.symbols.KaNamedClassSymbol
import org.jetbrains.kotlin.analysis.api.symbols.KaPropertySymbol
import org.jetbrains.kotlin.analysis.api.symbols.KaSymbolModality
import org.jetbrains.kotlin.analysis.api.symbols.KaSymbolVisibility
import org.jetbrains.kotlin.name.Name
import org.jetbrains.kotlin.analysis.api.fir.types.KaFirType
import org.jetbrains.kotlin.analysis.api.types.KaType

context(session: KaSession)
internal fun KaClassType.liveNativeType(): NativeType? {
    val klass = symbol as? KaNamedClassSymbol ?: return null
    val marker = klass.annotations.firstOrNull { it.classId?.asSingleFqName()?.asString()=="dev.kjs.JsType" } ?: return null
    if (!klass.isExternal && (klass.modality!=KaSymbolModality.FINAL ||
            klass.annotations.none { it.classId?.asSingleFqName()?.asString()=="dev.kjs.KjsInline" })) return null
    fun arg(key:String) = (marker.arguments.firstOrNull { it.name.asString()==key }?.expression as?
        KaAnnotationValue.ConstantValue)?.value?.value as? String ?: ""
    val module = arg("module")
    val name = arg("name")
    val field = arg("valueProperty")
    if (!nativeReferenceIsValid(module,name,field,typeArguments.size))
        throw PendingExport("Invalid @JsType on $classId")
    val mutable = field.isNotEmpty() && with(session) { klass.declaredMemberScope }.callables(Name.identifier(field))
        .filterIsInstance<KaPropertySymbol>().any {
            it.visibility==KaSymbolVisibility.PUBLIC && it.setter?.visibility==KaSymbolVisibility.PUBLIC
        }
    return NativeType(classId.asSingleFqName().asString(),module,name,field,mutable)
}

internal fun nativeReference(module: String, name: String, readonly: Boolean, args: List<String>): String {
    val ref = "import(" + JsonPrimitive(module) + ")." + name +
        if (args.isEmpty()) "" else args.joinToString(", ", "<", ">")
    return if (readonly) "Readonly<$ref>" else ref
}

internal fun KaType.hasEditorView() =
    (this as? KaFirType)?.coneType?.attributes?.get(TsView::class)!=null

// A draft can expose a projected row (including under Promise) without
// recompiling the module. Only read in-memory rows and local declarations.
// No checker call is allowed from a K2 read action.
internal fun liveProjection(type: KaType): String {
    val view = (type as? KaFirType)?.coneType?.attributes?.get(TsView::class)
        ?: throw PendingExport("Missing TS declaration for JS result")
    val registry = view.registry
    var remaining = 512
    val active = mutableSetOf<String>()
    fun render(t: TsType, depth:Int):String {
        if (depth>18 || --remaining<0) throw PendingExport("Large projected JS result")
        fun child(value:TsType)=render(value,depth+1)
        return when(t.kind) {
            "shape" -> {
                if (!active.add(t.text)) throw PendingExport("Recursive JS result")
                try {
                    if (t.text !in registry.rows.keys && registry.named.knows(t.text))
                        registry.named.materialize(t.text)
                    child(registry.rows[t.text] ?: throw PendingExport("Unresolved JS result"))
                } finally { active.remove(t.text) }
            }
            "externalType" -> {
                val info = t[1][0]
                nativeReference(t[0].text, t.text, info.text.isNotEmpty() && !info[0].writable,
                    t.parts.drop(2).map(::child))
            }
            "record" -> t.parts.joinToString("; ","{ "," }") { field ->
                if (field.kind !in setOf("val","var","val?","var?") || field.parts.size!=1)
                    throw PendingExport("Unresolved JS member "+field.text)
                (if (field.writable) "" else "readonly ")+JsonPrimitive(field.text).toString()+
                    (if (field.optional) "?" else "")+": "+child(field[0])
            }
            "nullable" -> child(t.only)+when(t.text) {
                "undefined" -> " | undefined"
                "both" -> " | null | undefined"
                else -> " | null"
            }
            "array","readonlyArray" -> (if (t.kind=="array") "Array" else "ReadonlyArray")+"<"+child(t[0])+">"
            "jsMap","jsSet","readonlyMap","readonlySet" -> t.parts.joinToString(", ",t.collectionName()+"<",">",transform=::child)
            "asyncIterable","iterable","iterator","iterableIterator" -> t.kind.replaceFirstChar { it.uppercase() }+"<"+child(t.only)+">"
            "promise","promiseLike" -> (if(t.kind=="promise") "Promise" else "PromiseLike")+"<"+child(t.only)+">"
            "function" -> t.parts.dropLast(1).mapIndexed { i,v -> "p$i: "+child(v) }.joinToString(", ","((",") => ")+child(t.parts.last())+")"
            "int","number" -> "number"
            "dynamic" -> "any"
            "string","boolean","null","undefined","void","unknown","never" -> t.kind
            else -> throw PendingExport("Unresolved JS type "+t.kind)
        }
    }
    return render(TsType("shape",view.id),0)
}
