@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)

package dev.kjs.query

import com.google.gson.JsonPrimitive
import dev.kjs.dev.jsEntry
import dev.kjs.dev.publicJsMember
import com.intellij.psi.PsiErrorElement
import com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.analysis.api.types.*
import org.jetbrains.kotlin.analysis.api.symbols.symbol
import org.jetbrains.kotlin.analysis.api.symbols.KaValueParameterSymbol
import org.jetbrains.kotlin.analysis.api.symbols.KaClassSymbol
import org.jetbrains.kotlin.analysis.api.symbols.KaNamedFunctionSymbol
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.*
import java.io.File

internal class PendingExport(reason: String) : RuntimeException(reason)
private fun pending(reason: String): Nothing = throw PendingExport(reason)
private val jsIdentifier = Regex("[\\p{L}_$][\\p{L}\\p{N}_$]*")
private fun identifier(name: String?) = name?.takeIf(jsIdentifier::matches) ?: pending("Invalid export name: $name")

private fun KtNamedDeclaration.externalName(): String {
    val alias = annotationEntries.firstOrNull { it.shortName?.asString()=="JsName" }
        ?: return identifier(name)
    val literal = alias.valueArguments.singleOrNull()?.getArgumentExpression() as? KtStringTemplateExpression
    return identifier(literal?.entries?.singleOrNull()?.let { (it as? KtLiteralStringTemplateEntry)?.text })
}

private fun KtNamedDeclaration.exportKey(): LiveKey? {
    if (!jsEntry()) return null
    val kind = when (this) {
        is KtClass -> "class"
        is KtNamedFunction -> "function"
        is KtProperty -> "property"
        else -> return null
    }
    return LiveKey(kind,externalName())
}

// PSI determines the invalidation set, never the type of a callable. Keep
// strings instead of PSI offsets: moving another declaration isn't a change.
internal fun KtFile.liveSource(projectionAnnotations:Set<String> = emptySet()): LiveSource {
    if (PsiTreeUtil.findChildOfType(this,PsiErrorElement::class.java)!=null)
        pending("Incomplete Kotlin syntax in $name")
    val header = listOf(packageFqName.asString(),fileAnnotationList?.text,importList?.text).joinToString("\n")
    val items = mutableListOf<LiveSymbol>()
    // The project plugin still receives the full annotation via EditorFacts.
    // Only its plain string metadata is irrelevant to Kotlin's own exported
    // class. A change to a type, a member or @JsName must still invalidate it.
    val labels = projectionAnnotations.flatMapTo(mutableSetOf()) { fq ->
        val simple = fq.substringAfterLast('.')
        val imports = importDirectives.filter { it.importedFqName?.asString()==fq }
        val explicit = imports.map { it.aliasName ?: simple }
        val wildcard = importDirectives.any { it.isAllUnder && it.importedFqName?.asString()==fq.substringBeforeLast('.') }
        val here = packageFqName.asString()==fq.substringBeforeLast('.')
        val visible = if (wildcard || here) explicit + simple else explicit
        listOf(fq) + visible.filter { name ->
            name !in setOf("JsName","JsExport","JsIgnore","JsSignature") &&
                (here && name==simple || declarations.none { (it as? KtNamedDeclaration)?.name==name }) &&
                importDirectives.none { it.importedName?.asString()==name && it.importedFqName?.asString()!=fq }
        }
    }
    fun record(declaration:KtNamedDeclaration, key:LiveKey?) {
        val local = declaration.name ?: return
        val defines = mutableSetOf(local)
        // A new member of Book must not invalidate every occurrence of
        // the type Book. Keep constructor/header and members separate.
        val stop = when (declaration) {
            is KtClassOrObject -> {
                declaration.primaryConstructorParameters.filter { it.hasValOrVar() }.mapNotNullTo(defines) { it.name }
                declaration.body
            }
            is KtNamedFunction -> declaration.bodyExpression?.takeIf {
                declaration.typeReference!=null || declaration.hasBlockBody()
            }
            else -> null
        }
        val end = stop?.textRange?.startOffset ?: declaration.textRange.endOffset
        val uses = PsiTreeUtil.findChildrenOfType(declaration,KtNameReferenceExpression::class.java)
            .asSequence().filter { it.textRange.startOffset < end }
            .mapTo(mutableSetOf()) { it.getReferencedName() }
        val start=declaration.textRange.startOffset
        var signature = declaration.text.take(end-start).trimEnd()
        if (labels.isNotEmpty()) for (entry in declaration.annotationEntries.asReversed()) {
            if (entry.typeReference?.text !in labels) continue
            for (arg in entry.valueArguments.asReversed()) {
                val text=arg.getArgumentExpression() as? KtStringTemplateExpression ?: continue
                if (text.entries.any { it !is KtLiteralStringTemplateEntry }) continue
                val range=text.textRange
                signature=signature.replaceRange(range.startOffset-start,range.endOffset-start,"\"\"")
            }
        }
        items.add(LiveSymbol(local,key,signature,uses,defines))
        if (declaration is KtClassOrObject) for (member in declaration.declarations.filterIsInstance<KtNamedDeclaration>())
            record(member,key)
    }
    for (d in declarations.filterIsInstance<KtNamedDeclaration>()) record(d,d.exportKey())
    return LiveSource(header,items)
}

// This is an adapter over IDEA's live K2 FIR session. The supported ABI
// follows the JS export format (including getters, optional arguments and
// top-level property boxes). Unknown types never silently become "any".
internal class FirExports(private val unit:LiveUnit, private val destinations: Map<String,String>) {
    fun read(file: KtFile, wanted: Set<LiveKey>, problems:MutableMap<LiveKey,String>): Map<LiveKey,String> {
        val declarations = file.declarations.filterIsInstance<KtNamedDeclaration>().mapNotNull { d ->
            val key = d.exportKey()?.takeIf { it in wanted } ?: return@mapNotNull null
            key to d
        }
        if (declarations.isEmpty()) return emptyMap()
        if (declarations.distinctBy { it.first.name }.size != declarations.size)
            pending("Ambiguous JS exports in " + file.name)
        return analyze(file) {
            declarations.mapNotNull { (key,d) ->
                try {
                    val text = when (d) {
                        is KtClass -> renderClass(d)
                        is KtProperty -> renderProperty(key.name,d.symbol.returnType,d.isVar && d.writable(),true)
                        is KtNamedFunction -> renderFunction(d,true)
                        else -> pending("Unsupported export: " + key.name)
                    }
                    key to text
                } catch (e:PendingExport) {
                    // Deleting a property may break a downstream inferred
                    // return. Keep that signature alone, still publish the
                    // deletion so TypeScript can flag its own stale reads.
                    problems[key] = file.name+" · "+key.name+" · "+e.message
                    null
                }
            }.toMap()
        }
    }

    context(session: KaSession)
    private fun renderType(t: KaType, depth:Int=0, exportedResult:Boolean=false): String {
        if (depth>18) pending("Nested type exceeds live declaration budget")
        if (t is KaDynamicType) return "any"
        fun nested(arg:KaType):String = renderType(arg,depth+1)
        val value = when (t) {
            is KaTypeParameterType -> identifier(t.name.asString())
            is KaFunctionType -> {
                if (t.hasReceiver || t.contextParameterTypes.isNotEmpty()) pending("Unsupported callback receiver")
                t.parameterTypes.mapIndexed { i, arg -> "p$i: " + nested(arg) }.joinToString(", ","(",") => ") +
                    asyncResult(nested(t.returnType), t.isSuspend,t.returnType is KaTypeParameterType)
            }
            is KaClassType -> {
                val fq = if (t.hasEditorView()) "dev.kjs.jsinfer" else t.classId.asSingleFqName().asString()
                val native = t.liveNativeType()
                if (native != null) nativeReference(native.module,native.name,
                    native.property.isNotEmpty() && !native.writable,
                    t.typeArguments.map { nested(it.type ?: pending("Star projection in $fq")) })
                else when (fq) {
                    "kotlin.Byte","kotlin.Short","kotlin.Int","kotlin.Float","kotlin.Double","kotlin.Number" -> "number"
                    "kotlin.String" -> "string"
                    "kotlin.Boolean" -> "boolean"
                    "kotlin.Unit" -> "void"
                    "kotlin.Nothing" -> "never"
                    "kotlin.Any" -> "any"
                    "dev.kjs.jsinfer" -> liveProjection(t)
                    "kotlin.ByteArray" -> "Int8Array"
                    "kotlin.ShortArray" -> "Int16Array"
                    "kotlin.IntArray" -> "Int32Array"
                    "kotlin.FloatArray" -> "Float32Array"
                    "kotlin.DoubleArray" -> "Float64Array"
                    else -> {
                        val name = when (fq) {
                            "kotlin.Array", "kotlin.js.collections.JsArray" -> "Array"
                            "kotlin.js.Promise" -> "Promise"
                            "kotlin.js.JsPromiseLike" -> "PromiseLike"
                            "kotlin.js.JsAsyncIterable" -> "AsyncIterable"
                            "kotlin.js.JsIterable" -> "Iterable"
                            "kotlin.js.JsIterator" -> "Iterator"
                            "kotlin.js.JsIterableIterator" -> "IterableIterator"
                            "kotlin.js.collections.JsReadonlyArray" -> "ReadonlyArray"
                            "kotlin.js.collections.JsMap" -> "Map"
                            "kotlin.js.collections.JsReadonlyMap" -> "ReadonlyMap"
                            "kotlin.js.collections.JsSet" -> "Set"
                            "kotlin.js.collections.JsReadonlySet" -> "ReadonlySet"
                            "kotlin.collections.Map", "kotlin.collections.MutableMap",
                            "kotlin.collections.Set", "kotlin.collections.MutableSet" -> {
                                if (!exportedResult || t.annotations.none { it.classId==storageId })
                                    pending("Unproven JS collection storage for $fq")
                                TsType(collectionKind(fq)).collectionName()
                            }
                            "kotlin.collections.HashMap", "kotlin.collections.LinkedHashMap",
                            "kotlin.collections.HashSet", "kotlin.collections.LinkedHashSet" -> {
                                val name=TsType(collectionKind(fq)).collectionName()
                                fun bases(value: KaClassType) = (value.symbol as? KaClassSymbol)?.superTypes
                                    .orEmpty().filterIsInstance<KaClassType>()
                                if (!exportedResult || bases(t).flatMap { listOf(it)+bases(it) }.none {
                                    it.classId.asSingleFqName().asString()=="kotlin.js.collections.Js"+name
                                }) pending("No native collection ABI for $fq")
                                name
                            }
                            else -> {
                                val target = t.symbol.psi as? KtClass ?: pending("No live TS mapping for $fq")
                                val exported = target.exportKey()?.name ?: pending("Unexported class $fq")
                                val other = destinations[target.containingFile.virtualFile?.path]
                                    ?: pending("Missing declaration module for $fq")
                                if (other == unit.path) exported else {
                                    val path = File(other).relativeTo(File(unit.path).parentFile)
                                        .invariantSeparatorsPath.removeSuffix(".d.mts") + ".mjs"
                                    val spec = if (path.startsWith("../")) path else "./$path"
                                    "import(" + JsonPrimitive(spec) + ")." + exported
                                }
                            }
                        }
                        val owned = exportedResult && fq.startsWith("kotlin.collections.") &&
                            name in setOf("Map","Set","ReadonlyMap","ReadonlySet")
                        val nestedResult = owned || exportedResult && name in setOf("Promise","PromiseLike","AsyncIterable","Array","ReadonlyArray")
                        val result = if (t.typeArguments.isEmpty()) name else name+t.typeArguments.joinToString(", ","<",">") {
                            renderType(it.type ?: pending("Star projection in $fq"),depth+1,exportedResult=nestedResult)
                        }
                        // Mirror the marker already present on Kotlin's KtMap
                        // and KtSet. A JS Set may be read but cannot replace
                        // a Kotlin MutableSet held inside an exported map.
                        if (owned) "$result & { readonly __doNotUseOrImplementIt: unknown }" else result
                    }
                }
            }
            else -> pending("FIR cannot resolve the exported type yet")
        }
        return if (t.isMarkedNullable) "Nullable<$value>" else value
    }

    private fun asyncResult(result:String,suspending:Boolean,generic:Boolean):String = when {
        !suspending -> result
        generic || result.contains("Promise<") || result.contains("PromiseLike<") -> "Promise<Awaited<$result>>"
        else -> "Promise<$result>"
    }

    context(session: KaSession)
    private fun generics(d:KtTypeParameterListOwner): String {
        if (d.typeConstraints.isNotEmpty()) pending("Complex type bounds on " + d.name)
        if (d.typeParameters.isEmpty()) return ""
        return d.typeParameters.joinToString(", ","<",">") {
            identifier(it.name) + (it.extendsBound?.let { b -> " extends " + renderType(b.type) } ?: "")
        }
    }

    context(session: KaSession)
    private fun parameters(values:List<KtParameter>, allOptional:Boolean=false):String {
        val required = values.indexOfLast { !it.hasDefaultValue() }
        return values.mapIndexed { i,p ->
            val symbol = p.symbol
            val type = if (symbol is KaValueParameterSymbol && symbol.isVararg)
                symbol.varargArrayType ?: pending("Unresolved vararg " + p.name) else symbol.returnType
            val value = renderType(type)
            val optional = p.hasDefaultValue()
            identifier(p.name) + (if (allOptional || optional && i>required) "?: " else ": ") + value +
                (if (!allOptional && optional && i<required) " | undefined" else "")
        }.joinToString(", ","(",")")
    }

    context(session: KaSession)
    private fun renderFunction(d: KtNamedFunction, top:Boolean): String {
        if (d.receiverTypeReference!=null)
            pending("Unsupported export receiver on " + d.name)
        val suspending = d.hasModifier(KtTokens.SUSPEND_KEYWORD)
        (d.symbol as? KaNamedFunctionSymbol)?.jsContract()?.let { signature ->
            val host = d.project.getService(TypeScriptHost::class.java) ?: pending("No TypeScript host")
            val text = host.exportSignature(d.externalName(),signature,d.valueParameters.size,
                d.valueParameters.indexOfFirst { it.isVarArg },suspending)
            return if (top) text else text.removePrefix("export declare function ")
        }
        val prefix = if (top) "export declare function " else ""
        val result=renderType(d.symbol.returnType,exportedResult=true)
        val generic = d.typeParameters.isNotEmpty() || (d.parent?.parent as? KtClass)?.typeParameters?.isNotEmpty()==true
        return prefix+d.externalName()+generics(d)+parameters(d.valueParameters)+": "+
            asyncResult(result,suspending,generic)+";"
    }

    private fun KtProperty.writable() = setter?.let {
        !it.hasModifier(KtTokens.PRIVATE_KEYWORD) && !it.hasModifier(KtTokens.INTERNAL_KEYWORD) &&
            !it.hasModifier(KtTokens.PROTECTED_KEYWORD)
    } ?: true

    context(session: KaSession)
    private fun renderProperty(name:String,t:KaType,mutable:Boolean,top:Boolean): String {
        val type = renderType(t)
        if (top) return "export declare const $name: { get(): $type;" +
            (if (mutable) " set(value: $type): void;" else "") + " };"
        return "get $name(): $type;" + if (mutable) "\n    set $name(value: $type);" else ""
    }

    context(session: KaSession)
    private fun renderClass(d:KtClass):String {
        if (d.isInterface() || d.isEnum() || d.isAnnotation() || d.isValue() ||
            d.superTypeListEntries.isNotEmpty() || d.secondaryConstructors.isNotEmpty())
            pending("Class needs a full JS export: " + d.name)
        val members = mutableListOf<String>()
        val args = d.primaryConstructorParameters
        val ctor = d.primaryConstructor
        if (ctor!=null && !ctor.publicJsMember()) pending("Non-public constructor on " + d.name)
        members.add("constructor"+parameters(args)+";")
        for (arg in args) if (arg.hasValOrVar() && arg.publicJsMember()) {
            members.add(renderProperty(arg.externalName(),arg.symbol.returnType,arg.isMutable,false))
        }
        for (member in d.declarations.filterIsInstance<KtNamedDeclaration>()) {
            if (!member.publicJsMember()) continue
            when (member) {
                is KtProperty -> members.add(renderProperty(member.externalName(),member.symbol.returnType,
                    member.isVar && member.writable(),false))
                is KtNamedFunction -> members.add(renderFunction(member,false))
                else -> pending("Nested declaration in " + d.name)
            }
        }
        if (d.isData()) {
            val defined = d.declarations.filterIsInstance<KtNamedFunction>().map { it.externalName() }
            val typeArgs = if (d.typeParameters.isEmpty()) "" else
                d.typeParameters.joinToString(", ","<",">") { identifier(it.name) }
            members.add("copy"+parameters(args,allOptional=true)+": "+d.externalName()+typeArgs+";")
            if ("toString" !in defined) members.add("toString(): string;")
            if ("hashCode" !in defined) members.add("hashCode(): number;")
            if ("equals" !in defined) members.add("equals(other: Nullable<any>): boolean;")
        }
        val abstract = if (d.hasModifier(KtTokens.ABSTRACT_KEYWORD)) "abstract " else ""
        return "export declare "+abstract+"class "+d.externalName()+generics(d)+" {\n    "+
            members.joinToString("\n    ")+"\n}"
    }
}
