package dev.kjs.dev

import java.io.File
import dev.evilkt.kmr.compiler.LookupIndex
import dev.evilkt.kmr.compiler.LookupName
import org.jetbrains.kotlin.incremental.components.LookupTracker
import org.jetbrains.kotlin.incremental.components.Position
import org.jetbrains.kotlin.incremental.components.ScopeKind
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.*

internal typealias Lookup = LookupName
internal val Lookup.fqName get() = if (scope.isEmpty()) name else "$scope.$name"

// K2 also records names considered during resolution. This catches new
// overloads, aliases and members shadowing a previously selected extension.
internal class SourceLookups : LookupTracker {
    val byFile = mutableMapOf<File,MutableSet<Lookup>>()
    override val requiresPosition = false
    override fun clear() = byFile.clear()
    @Synchronized
    override fun record(filePath: String, position: Position, scopeFqName: String, scopeKind: ScopeKind, name: String) {
        byFile.getOrPut(File(filePath)) { linkedSetOf() }.add(Lookup(scopeFqName,name))
    }
}

internal class Rebuild(val why: String) : RuntimeException(why)

internal class SourceAbi(private val psi: KtPsiFactory, private val bodyProperty: String?, private val bodyFactory: String?) {
    data class Shape(
        val pkg: String,
        val imports: Map<String,String>,
        val explicit: Set<Lookup>,
        val fixed: List<List<String>>,
        val signatures: Map<Lookup,List<String>>,
        val declared: Set<Lookup>,
        val inferred: Set<Lookup>,
        val exports: Set<Lookup>,
        val classes: Set<Lookup>,
        val requiresFullCheck: Boolean,
        val sensitive: Set<Lookup>
    ) {
        val movable get() = fixed.isEmpty() && !requiresFullCheck
    }

    private fun shape(text: String): Shape {
        val source = psi.createFile(text)
        val pkg = source.packageFqName.asString()
        val fixed = mutableListOf<List<String>>()
        val declared = mutableSetOf<Lookup>()
        val inferred = mutableSetOf<Lookup>()
        val exports = mutableSetOf<Lookup>()
        val classes = mutableSetOf<Lookup>()
        val signatures = linkedMapOf<Lookup,MutableList<String>>()
        val sensitive = mutableSetOf<Lookup>()
        var requiresFullCheck = false
        val imports = source.importDirectives.associate { it.text to (it.importedName?.asString() ?: "*") }
        val explicit = source.importDirectives.mapNotNull { directive ->
            val target = directive.importedFqName ?: return@mapNotNull null
            if (directive.isAllUnder || target.isRoot) null else Lookup(target.parent().asString(),target.shortName().asString())
        }.toSet()
        val ordinary = source.annotationEntries.all { it.shortName?.asString() in setOf("OptIn","JsFileName","JsExport","JsAutoExport") }
        val allExports = source.annotationEntries.any { it.shortName?.asString()=="JsExport" }
        if (!ordinary) fixed.add(source.annotationEntries.map { it.text })
        val scalar = setOf("String","Boolean","Int","Double","Float","Byte","Short","Unit")
        fun record(key: Lookup, signature: String) {
            signatures.getOrPut(key) { mutableListOf() }.add(signature)
        }
        fun inspect(declaration: KtDeclaration, owner: Lookup? = null, component: Boolean = false) {
            val name = (declaration as? KtNamedDeclaration)?.name
            val key = name?.let { Lookup(owner?.fqName ?: pkg,it) }
            if (key != null) {
                declared += key
                if (declaration is KtNamedDeclaration && (if (owner==null) declaration.jsEntry()
                    else owner in exports && declaration.publicJsMember())) exports += key
            }
            val fn = declaration as? KtNamedFunction
            val body = fn?.bodyExpression
            val private = declaration.hasModifier(KtTokens.PRIVATE_KEYWORD)
            val inline = declaration.hasModifier(KtTokens.INLINE_KEYWORD)
            if (!private && (inline || declaration.hasModifier(KtTokens.CONST_KEYWORD) ||
                fn?.annotationEntries?.any { it.shortName?.asString()=="JsSignature" } == true))
                requiresFullCheck = true
            if (ordinary && !allExports && owner == null && key != null && declaration is KtClassOrObject) {
                val marker = System.getProperty("kjs.componentAnnotation")?.substringAfterLast('.')
                val isComponent = marker != null && declaration.annotationEntries.any { it.shortName?.asString() == marker }
                val regular = declaration.annotationEntries.isEmpty() && declaration.superTypeListEntries.isEmpty() &&
                    declaration.typeParameters.isEmpty() && declaration is KtClass && !declaration.isInterface() &&
                    !declaration.isEnum() && !declaration.isData() && !declaration.isAnnotation() &&
                    !declaration.isValue() && !declaration.hasModifier(KtTokens.OPEN_KEYWORD) &&
                    !declaration.hasModifier(KtTokens.ABSTRACT_KEYWORD) && !declaration.hasModifier(KtTokens.SEALED_KEYWORD)
                val singleton = declaration is KtObjectDeclaration && declaration.annotationEntries.isEmpty() &&
                    declaration.superTypeListEntries.isEmpty() && !declaration.isCompanion()
                if (regular || singleton || isComponent) {
                    val prefix = text.substring(declaration.textRange.startOffset,
                        declaration.body?.textRange?.startOffset ?: declaration.textRange.endOffset).trimEnd()
                    if (isComponent) fixed.add(listOf(prefix)) else classes.add(key)
                    record(key,prefix)
                    declaration.declarations.forEach { inspect(it,key,isComponent) }
                    return
                }
            }
            val simpleBoundary = owner == null && fn != null &&
                (fn.annotationEntries.isEmpty() || fn.annotationEntries.size==1 &&
                    (fn.hasJsMarker("kotlin.js.JsExport") || fn.hasJsMarker("dev.kjs.JsIgnore"))) &&
                (fn.typeReference == null || fn.typeReference?.text in scalar) &&
                fn.valueParameters.all { it.typeReference?.text in scalar && !it.isVarArg } &&
                fn.typeParameters.isEmpty() && fn.receiverTypeReference == null
            val simple = ordinary && key != null && (!component || private) &&
                (declaration.annotationEntries.isEmpty() && !allExports || simpleBoundary) && !inline &&
                !declaration.hasModifier(KtTokens.EXTERNAL_KEYWORD) && !declaration.hasModifier(KtTokens.OVERRIDE_KEYWORD) &&
                !declaration.hasModifier(KtTokens.OPERATOR_KEYWORD)
            when {
                simple && key != null && fn != null && body != null && !body.text.contains("contract") -> {
                    record(key,text.substring(fn.textRange.startOffset,body.textRange.startOffset).trimEnd())
                    if (fn.typeReference == null && !fn.hasBlockBody()) inferred += key
                }
                simple && key != null && !component && declaration is KtProperty &&
                    !declaration.hasDelegate() && declaration.accessors.isEmpty() &&
                    !declaration.hasModifier(KtTokens.CONST_KEYWORD) -> {
                    if (declaration.typeReference == null) inferred += key
                    record(key,text.substring(declaration.textRange.startOffset,
                        declaration.initializer?.textRange?.startOffset ?: declaration.textRange.endOffset).trimEnd())
                }
                else -> {
                    val contract = if (owner == null) psi.contract(declaration.text,bodyProperty,bodyFactory,true)
                        else psi.contract("class Host {\n"+declaration.text+"\n}",bodyProperty,bodyFactory,true)
                    fixed += listOf(owner?.fqName.orEmpty()) + contract
                    if (key != null) sensitive += key
                }
            }
        }
        for (declaration in source.declarations) inspect(declaration)
        return Shape(pkg,imports,explicit,fixed,signatures,declared,inferred,exports,classes,requiresFullCheck,sensitive)
    }

    private val shapes = mutableMapOf<File,Shape>()
    private val uses = mutableMapOf<File,Set<Lookup>>()
    private val lookups = LookupIndex<File>()
    data class Plan(
        val files: LinkedHashSet<File>,
        val edits: Map<File,Shape>,
        val removed: Set<File>,
        val names: MutableSet<Lookup>,
        val exports: MutableSet<String>,
        val imports: Boolean
    )

    fun prime(text: Map<File,String>, tracker: SourceLookups) {
        for ((file,contents) in text) shapes[file] = shape(contents)
        install(text.keys,tracker)
    }

    fun plan(edits: List<File>, structural: Set<File>, next: Map<File,String>, removed: Set<File>,
             previous: Map<File,String>): Plan {
        val changed = linkedSetOf<Lookup>()
        val updates = structural.associateWith { shape(next.getValue(it)) }
        val exports = mutableSetOf<String>()
        var imports = false
        val before = (structural + removed).mapNotNull(shapes::get)
        // Compare declaration sets independently of path. Renaming a file
        // with unchanged Kotlin declarations only changes the JS import edges.
        fun collect(items: Collection<Shape>) = items.flatMap { it.signatures.entries }
            .groupBy({ it.key },{ it.value }).mapValues { it.value.flatten().sorted() }
        val oldKeys = collect(before)
        val newKeys = collect(updates.values)
        for (key in oldKeys.keys + newKeys.keys) if (oldKeys[key] != newKeys[key]) changed += key
        val moved = mutableSetOf<File>()
        val added = updates.keys - shapes.keys
        for (file in removed) {
            val old = shapes.getValue(file)
            val same = added.firstOrNull { it !in moved && previous[file] == next[it] &&
                (old.movable || it.name == file.name) }
            if (same != null) moved.add(same)
            else {
                if (!old.movable) throw Rebuild("Removed plugin or layout input")
                // Moving and editing at once may change inferred types even
                // if the text of every explicit signature stayed identical.
                changed += old.inferred
            }
        }
        for ((file,fresh) in updates) {
            val old = shapes[file]
            if (old == null) {
                if (!fresh.movable && file !in moved) throw Rebuild("New plugin or layout input")
                if (fresh.exports.isNotEmpty()) exports += file.path
                continue
            }
            if (old.fixed != fresh.fixed || old.pkg != fresh.pkg && (!old.movable || !fresh.movable))
                throw Rebuild("Class, plugin or export contract changed")
            for (key in old.classes.intersect(fresh.classes))
                if (old.signatures[key] != fresh.signatures[key]) throw Rebuild("Class header changed")
            if (old.imports != fresh.imports) {
                imports = true
                val diff = (old.imports.keys - fresh.imports.keys) + (fresh.imports.keys - old.imports.keys)
                val headers = fresh.fixed.flatten() + fresh.signatures.values.flatten()
                for (item in diff) {
                    val name = old.imports[item] ?: fresh.imports.getValue(item)
                    if (name == "*" || headers.any { Regex("(?<![\\w`])"+Regex.escape(name)+"(?![\\w`])").containsMatchIn(it) })
                        throw Rebuild("Import can change a declaration or KSP input")
                }
            }
            if (old.exports != fresh.exports || fresh.exports.any { it in changed }) exports += file.path
        }
        val plan = Plan(LinkedHashSet(edits),updates,removed,changed,exports,imports)
        includeUsers(plan)
        return plan
    }

    fun includeUsers(plan: Plan) {
        if (plan.names.isEmpty()) return
        if (uses.isNotEmpty() && uses.values.none { it.isNotEmpty() }) throw Rebuild("No compiler lookup records")
        val affected = lookups.users(plan.names)
        // Keep compilation order independent of which lookup changed first.
        for (file in shapes.keys) if (file in affected && file !in plan.removed) plan.files.add(file)
    }

    fun inferredChange(plan: Plan, file: File, name: Lookup) {
        val s = plan.edits[file] ?: shapes.getValue(file)
        if (name in s.sensitive || name !in s.signatures && name !in shapes[file]?.signatures.orEmpty() ||
            name in s.inferred && name in s.exports && name in shapes[file]?.exports.orEmpty())
            throw Rebuild("Inferred export or plugin type changed")
        plan.names += name
    }

    fun checkResults(plan: Plan, file: File, simple: Set<Lookup>) {
        val shape = plan.edits[file] ?: shapes.getValue(file)
        if (file in plan.edits || plan.names.isNotEmpty()) {
            if (shape.requiresFullCheck || !simple.containsAll(shape.inferred))
                throw Rebuild("Inline, projected or complex inferred ABI in ${file.name}")
        }
    }

    fun commit(plan: Plan, tracker: SourceLookups) {
        for (file in plan.removed) { shapes.remove(file); uses.remove(file); lookups.remove(file) }
        shapes.putAll(plan.edits)
        install(plan.files,tracker)
    }

    fun memberImpact(file: File, before: String, next: Map<File,String>): String {
        val shape = shapes[file] ?: return ""
        if (!shape.movable || shape.exports.isNotEmpty()) return ""
        val owner = shape.classes.singleOrNull() ?: return ""
        return MemberHmr.select(psi,file,owner,before,next,uses)
    }

    private fun install(files: Collection<File>, tracker: SourceLookups) {
        for (file in files) {
            val observed = tracker.byFile[file].orEmpty()
            uses[file] = observed
            val shape = shapes.getValue(file)
            lookups.replace(file, observed + shape.explicit + shape.declared)
        }
    }
}
