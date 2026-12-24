package dev.kjs.dev

import java.io.File
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.*

// An ABI diff alone misses changes inside a function. Keep this analysis
// independent of incremental compilation: it can only narrow an HMR update.
internal object MemberHmr {
    private data class Methods(
        val header: String,
        val bodies: Map<String,List<String>>,
        val calls: Map<String,Set<String>>
    )

    private fun methods(psi: KtPsiFactory, text: String, owner: Lookup): Methods? {
        val source = psi.createFile(text)
        val klass = source.declarations.singleOrNull() as? KtClass ?: return null
        if (klass.name != owner.name || source.packageFqName.asString() != owner.scope ||
            klass.primaryConstructor != null || klass.superTypeListEntries.isNotEmpty() ||
            klass.typeParameters.isNotEmpty() || klass.annotationEntries.isNotEmpty() ||
            source.annotationEntries.isNotEmpty() || klass.isInterface() || klass.isEnum() ||
            klass.isValue() || klass.isData() || klass.hasModifier(KtTokens.OPEN_KEYWORD) ||
            klass.hasModifier(KtTokens.ABSTRACT_KEYWORD) || klass.hasModifier(KtTokens.SEALED_KEYWORD)) return null
        val body = klass.body ?: return null
        val functions = klass.declarations.filterIsInstance<KtNamedFunction>()
        if (functions.size != klass.declarations.size) return null
        val bodies = mutableMapOf<String,MutableList<String>>()
        val edges = mutableMapOf<String,MutableSet<String>>()
        for (fn in functions) {
            val name = fn.name ?: return null
            if (fn.bodyExpression == null || fn.receiverTypeReference != null || fn.annotationEntries.isNotEmpty() ||
                fn.hasModifier(KtTokens.INLINE_KEYWORD) || fn.hasModifier(KtTokens.OVERRIDE_KEYWORD) ||
                fn.hasModifier(KtTokens.OPERATOR_KEYWORD) || fn.hasModifier(KtTokens.SUSPEND_KEYWORD)) return null
            val references = edges.getOrPut(name) { mutableSetOf() }
            var escapes = false
            fn.accept(object : KtTreeVisitorVoid() {
                override fun visitThisExpression(expression: KtThisExpression) { escapes = true }
                override fun visitSimpleNameExpression(expression: KtSimpleNameExpression) {
                    references.add(expression.getReferencedName())
                }
            })
            if (escapes || references.any { it == owner.name || it == "asDynamic" || it == "js" }) return null
            bodies.getOrPut(name) { mutableListOf() }.add(fn.text)
        }
        return Methods(text.substring(0,body.textRange.startOffset),bodies,edges)
    }

    // Prove that the receiver is used directly. A stored instance, a type
    // test, a reference to the constructor, etc. can outlive one ESM version.
    private fun direct(psi: KtPsiFactory, text: String, owner: Lookup, methods: Set<String>): Boolean {
        val source = psi.createFile(text)
        val names = source.importDirectives.filter { it.importedFqName?.asString() == owner.fqName }
            .mapNotNull { it.aliasName }.toSet() + owner.name
        val calls = mutableSetOf<String>()
        var safe = true
        val visitor = object : KtTreeVisitorVoid() {
            override fun visitSimpleNameExpression(expression: KtSimpleNameExpression) {
                if (expression.getReferencedName() !in names) return
                val construct = expression.parent as? KtCallExpression
                val dot = construct?.parent as? KtDotQualifiedExpression
                val call = dot?.selectorExpression as? KtCallExpression
                val target = (call?.calleeExpression as? KtNameReferenceExpression)?.getReferencedName()
                if (construct?.calleeExpression !== expression || dot?.receiverExpression !== construct ||
                    target == null || target !in methods) safe = false
                else calls.add(target)
            }
        }
        for (declaration in source.declarations) declaration.accept(visitor)
        return safe && calls == methods
    }

    fun select(psi: KtPsiFactory, file: File, owner: Lookup, before: String, next: Map<File,String>,
               uses: Map<File,Set<Lookup>>): String {
        val old = methods(psi,before,owner) ?: return ""
        val fresh = methods(psi,next.getValue(file),owner) ?: return ""
        if (old.header != fresh.header) return ""
        val names = old.bodies.keys + fresh.bodies.keys
        val changed = names.filterTo(linkedSetOf()) { old.bodies[it] != fresh.bodies[it] }
        if (changed.isEmpty()) return ""
        // Include callers inside the same class (including default arguments).
        val affected = changed.toMutableSet()
        do {
            val size = affected.size
            for (name in names) if (old.calls[name].orEmpty().any { it in affected } ||
                fresh.calls[name].orEmpty().any { it in affected }) affected.add(name)
        } while (affected.size > size)
        val rows = mutableListOf("file\t"+file.path,"owner\t"+owner.fqName)
        changed.forEach { rows.add("changed\t"+it) }
        affected.forEach { rows.add("affected\t"+it) }
        for ((user,lookups) in uses) {
            if (user == file) continue
            val calls = names.filterTo(mutableSetOf()) { Lookup(owner.fqName,it) in lookups }
            if (calls.isEmpty()) continue
            if (!direct(psi,next.getValue(user),owner,calls)) return ""
            rows.add((if (calls.any { it in affected }) "include\t" else "exclude\t")+user.path)
        }
        return rows.joinToString("\n")
    }
}
