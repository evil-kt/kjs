@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)

package dev.kjs.query

import com.intellij.openapi.progress.ProgressManager
import com.intellij.psi.util.PsiTreeUtil
import dev.evilkt.kmr.compiler.*
import dev.evilkt.kmr.type.SymbolId
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.components.resolveToCall
import org.jetbrains.kotlin.analysis.api.resolution.singleFunctionCallOrNull
import org.jetbrains.kotlin.analysis.api.resolution.singleVariableAccessCall
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType

internal sealed interface MemberOrigin {
    val module: String
    val source: String
    val function: String
    val name: String
}

internal data class ProjectedReturn(
    val key: ExportKey, override val source: String, override val function: String,
    val projection: String, val form: UsageForm
) : MemberOrigin {
    override val module get() = key.module
    override val name get() = key.name
}

// A native TS member can be navigated to but has no Kotlin rename owner.
internal data class ForeignMember(
    override val module: String, override val source: String, override val function: String,
    override val name: String, val target: SourceTarget, val operation: String? = null
) : MemberOrigin

private typealias Members = List<MemberOrigin>
private typealias Value = FlowValue<Members>
private data class ArgumentPath(val index: Int, val path: AccessPath)
private data class Returned(val summary: FlowSummary<Members>, val inputs: List<ArgumentPath>)

internal class ProjectionFacts {
    val dependencies = mutableSetOf<String>()
    val conflicts = mutableMapOf<SymbolId,String>()
    val navigation = mutableMapOf<Span,List<SourceTarget>>()

    fun storage(file: String, variable: String, inputs: Set<Members>) {
        for ((member, refs) in inputs.flatten().filterIsInstance<ProjectedReturn>().groupBy { it.name }) {
            val roots = refs.distinctBy { it.key.symbol() }
            if (roots.size <= 1) continue
            val owners = roots.joinToString { it.key.owner + "." + member }
            for (root in roots) conflicts[root.key.symbol()] =
                "Inferred type of '$variable' in $file depends on matching properties: $owners. " +
                    "Separate these values before renaming."
        }
    }
}

/** One reader per K2 read action. Only detached call summaries enter KMR. */
private class ProjectionReader(
    returns: Members, val bridges: Map<String,String>, val runtimes: Map<String,String>, val forwarders: Set<Pair<String,String>>,
    val sources: Set<String>, val facts: ProjectionFacts
) {
    private val byCallee = returns.groupBy { it.source to it.function }
    val callbacks = CallbackPlanner(sources,facts)
    private val summaries = mutableMapOf<Pair<KtNamedFunction,AccessPath>, Returned?>()

    // Only summarize source bodies whose result is structurally visible.
    // Side-effecting statement lists, open dispatch, recursion and compiled
    // code without a body cannot establish a forwarding proof.
    context(_: KaSession)
    private fun summary(fn: KtNamedFunction, access: AccessPath): Returned? {
        val key = fn to access
        if (key in summaries) return summaries[key]
        summaries[key] = null
        val path = fn.containingKtFile.virtualFile?.path ?: return null
        if (path !in sources) return null
        facts.dependencies.add(path)
        if ((!fn.isTopLevel && !fn.isLocal) || fn.receiverTypeReference != null ||
            fn.valueParameters.any { it.isVarArg }) return null
        val body = fn.bodyExpression ?: return null
        val scope = Body(fn,KotlinFlow.of(fn,callbacks))
        val results = if (fn.hasBlockBody()) {
            val lines = (body as? KtBlockExpression)?.statements.orEmpty()
            if (lines.dropLast(1).any {
                    when (it) {
                        is KtProperty -> it.isVar || it.hasDelegate()
                        is KtIfExpression -> it.then !is KtReturnExpression || it.`else` != null
                        else -> true
                    }
                }) return null
            scope.cfg.returns(lines.lastOrNull() as? KtReturnExpression ?: return null)
        } else listOf(body)
        val value = FlowValue.Choice(results.map { scope.source(it,access=access) })
        return Returned(scope.connect().summarize(value),scope.inputs.toList()).also { summaries[key] = it }
    }

    inner class Body(private val owner: KtNamedFunction?, val cfg: KotlinFlow) {
        val inputs = mutableListOf<ArgumentPath>()
        private val cache = mutableMapOf<Pair<ValueSite,AccessPath>,Value>()
        // Only requests for a nested projection need the producing expression
        // as well as the flat symbol roots. Both queries share the same CFG.
        private val producers by lazy {
            cfg.connect<ValueSite>({ expr,frame ->
                if (expr == null) FlowValue.Unknown else FlowValue.Source(ValueSite(expr,frame))
            }) { _,_ -> }
        }
        private val paths = ContainerPaths(cfg,runtimes,owner)

        context(_: KaSession)
        fun connect() = cfg.connect({ expr, frame -> source(expr,frame) }) { variable, inputs ->
            facts.storage(owner?.containingFile?.name.orEmpty(),variable,inputs)
        }

        context(_: KaSession)
        fun source(expression: KtExpression?, frame: CallFrame = cfg.invocations.root, access: AccessPath = emptyList()): Value {
            val value = expression?.let(KtPsiUtil::deparenthesize) ?: return FlowValue.Unknown
            if (access.size>16) return FlowValue.Unknown
            val site = ValueSite(value,frame)
            val key = site to access
            cache[key]?.let { return it }
            cache[key] = FlowValue.Unknown
            val result = frame.values[value]?.let { paths -> FlowValue.Choice(paths.map {
                if (it == null) FlowValue.Unknown else source(it.expression,it.frame,access)
            }) } ?: paths.route(value,access)?.let { routes ->
                FlowValue.Choice(routes.map { source(it.expression,frame,it.path) })
            } ?: when (value) {
                is KtIfExpression -> alternatives(listOf(value.then,value.`else`),frame,access)
                is KtWhenExpression -> alternatives(value.entries.map { it.expression },frame,access)
                is KtNameReferenceExpression -> {
                    val read = cfg.read(site)
                    when {
                        read == null -> reference(value,frame,access)
                        access.isEmpty() -> read
                        else -> {
                            val sites = producers.origins(read)
                            val values = sites.candidates.map { source(it.expression,it.frame,access) }
                            FlowValue.Choice(if (sites.complete) values else values + FlowValue.Unknown)
                        }
                    }
                }
                is KtCallExpression -> call(value,frame,access)
                else -> FlowValue.Unknown
            }
            val writes = if (value is KtNameReferenceExpression && access.isNotEmpty()) paths.writes(value,access) else emptyList()
            val answer = if (writes.isEmpty()) result else FlowValue.Choice(
                listOf(result, FlowValue.Unknown) + writes.map { source(it.expression,frame,it.path) })
            cache[key] = answer
            return answer
        }

        context(_: KaSession)
        private fun reference(value: KtNameReferenceExpression, frame: CallFrame, access: AccessPath): Value {
            val symbol = value.resolveToCall()?.singleVariableAccessCall()?.signature?.symbol?.psi
            if (symbol is KtProperty && symbol.isTopLevel && access.isEmpty()) {
                val inputs = byCallee[symbol.containingFile.virtualFile?.path to symbol.name]
                    ?.filterIsInstance<ForeignMember>()?.filter { it.operation!=null }
                if (!inputs.isNullOrEmpty()) return FlowValue.Source(inputs)
            }
            if (symbol is KtParameter && owner != null) {
                val index = owner.valueParameters.indexOf(symbol)
                if (index >= 0) {
                    val input = ArgumentPath(index,access)
                    if (input !in inputs) inputs.add(input)
                    return FlowValue.Parameter(inputs.indexOf(input))
                }
            }
            // Captured immutable locals can sit outside this function's CFG.
            val local = symbol as? KtProperty ?: return FlowValue.Unknown
            if (!local.isLocal || local.hasDelegate() || local.typeReference!=null) return FlowValue.Unknown
            val initial = source(local.initializer,frame.ownerOf(local),access)
            if (!local.isVar) return initial
            // A deferred read has no execution point. Do not mistake
            // capture time for invocation time.
            return FlowValue.Choice(listOf(FlowValue.Unknown,initial) +
                cfg.writes(frame,local).map { source(it.expression,it.frame,access) })
        }

        context(_: KaSession)
        private fun alternatives(branches: List<KtExpression?>, frame: CallFrame, access: AccessPath): Value {
            val results = branches.map { if (it is KtBlockExpression) it.statements.lastOrNull() else it }
                .filterNot { it is KtReturnExpression || it is KtThrowExpression ||
                    it is KtBreakExpression || it is KtContinueExpression }
            return FlowValue.Choice(results.map { source(it,frame,access) })
        }

        context(_: KaSession)
        private fun call(value: KtCallExpression, frame: CallFrame, access: AccessPath): Value {
            val resolved = value.resolveToCall()?.singleFunctionCallOrNull() ?: return FlowValue.Unknown
            val target = resolved.signature.symbol.psi as? KtNamedFunction ?: return FlowValue.Unknown
            val generated = target.containingFile.virtualFile?.path
            val bridge = bridges[generated]
            if (bridge != null) {
                val callee = bridge to (target.name ?: return FlowValue.Unknown)
                if (access.isEmpty()) {
                    val result = byCallee[callee] ?: byCallee[generated to callee.second]
                    if (result!=null) return FlowValue.Source(result)
                }
                if (callee !in forwarders) return FlowValue.Unknown
                return source(value.valueArguments.singleOrNull()?.getArgumentExpression(),frame,access)
            }
            val (summary,inputs) = summary(target,access) ?: return FlowValue.Unknown
            val args = MutableList<Value>(inputs.size) { FlowValue.Unknown }
            for ((argument, parameter) in resolved.valueArgumentMapping) {
                val position = target.valueParameters.indexOf(parameter.symbol.psi)
                for (i in summary.parameters) if (inputs[i].index==position) args[i] = source(argument,frame,inputs[i].path)
            }
            return summary.bind(args)
        }
    }
}

/** Resolve callees inside this read action. No PSI or FIR object enters the KMR snapshot. */
internal fun projectedReferences(
    file: KtFile, returns: Members, bridges: Map<String,String>, runtimes: Map<String,String>,
    forwarders: Set<Pair<String,String>>, facts: ProjectionFacts, sources: Set<String>
): List<SourceUse> {
    val names = returns.mapTo(mutableSetOf()) { it.name }
    val candidates = linkedMapOf<KtNamedFunction?,MutableList<KtExpression>>()
    fun candidate(value: KtExpression) {
        candidates.getOrPut(value.getParentOfType<KtNamedFunction>(true)) { mutableListOf() }.add(value)
    }
    for (name in PsiTreeUtil.findChildrenOfType(file,KtNameReferenceExpression::class.java))
        if (name.getReferencedName() in names) candidate(name)
    for (string in PsiTreeUtil.findChildrenOfType(file,KtStringTemplateExpression::class.java)) {
        val literal = string.entries.singleOrNull() as? KtLiteralStringTemplateEntry ?: continue
        if (literal.text in names) candidate(string)
    }
    for (local in PsiTreeUtil.findChildrenOfType(file,KtProperty::class.java)) {
        if (local.isLocal && local.isVar && local.typeReference == null)
            candidates.getOrPut(local.getParentOfType<KtNamedFunction>(true)) { mutableListOf() }
    }
    if (candidates.isEmpty()) return emptyList()
    return analyze(file) {
        val reader = ProjectionReader(returns,bridges,runtimes,forwarders,sources,facts)
        buildList {
            for ((owner, expressions) in candidates) {
                ProgressManager.checkCanceled()
                val scope = reader.Body(owner,KotlinFlow.of(owner,reader.callbacks))
                val flow = scope.connect()
                for (selector in expressions) {
                    val expression = selector.parent as? KtQualifiedExpression
                    val literal = selector as? KtStringTemplateExpression
                    val target = selector as? KtNameReferenceExpression
                    val token = target?.getReferencedNameElement() ?: literal?.entries?.singleOrNull() ?: continue
                    val name = target?.getReferencedName() ?: token.text
                    val argument = scope.cfg.bindings.names[selector]
                    // One physical token, possibly many invocations. A rename
                    // needs the same origin at every one of its call sites.
                    val receivers = scope.cfg.invocations.contexts(selector).mapNotNull { frame ->
                        if (argument!=null) scope.source(argument.first,frame)
                        else if (literal!=null) scope.cfg.bindings.keys[literal]?.let { paths ->
                            FlowValue.Choice(paths.map { scope.source(it.expression,frame,it.path) })
                        } else if (expression?.selectorExpression == selector) scope.source(expression.receiverExpression,frame)
                        else frame.implicit[target]?.let { scope.source(it.expression,it.frame) }
                    }
                    if (receivers.isEmpty()) continue
                    val trace = flow.origins(FlowValue.Choice(receivers))
                    val matches = trace.candidates.map { path -> path.filter {
                        it.name == name && (it as? ForeignMember)?.operation == argument?.second
                    } }
                    val origins = matches.flatten()
                    val members = origins.filterIsInstance<ProjectedReturn>()
                    val range = token.textRange
                    if (members.isEmpty()) {
                        if (origins.isNotEmpty() && trace.complete && matches.none { it.isEmpty() }) {
                            val span = Span(file.virtualFile.path,range.startOffset,range.endOffset)
                            facts.navigation[span] = origins.filterIsInstance<ForeignMember>().map { it.target }.distinct()
                        }
                        continue
                    }
                    val roots = members.distinctBy { it.key.symbol() }
                    val certain = trace.complete && members.size==origins.size && matches.none { it.isEmpty() } && roots.size == 1 &&
                        members.all { it.form == UsageForm.DIRECT }
                    val ids = members.map { it.projection }.distinct().sorted()
                    val projection = ids.singleOrNull() ?: ids.joinToString(",", "join:")
                    for (member in roots) add(SourceUse(member.key,file.virtualFile.path,
                        range.startOffset,range.endOffset,if (certain) UsageForm.DIRECT else UsageForm.UNCERTAIN,
                        projection,if (literal!=null) UsageRole.TYPE else UsageRole.READ))
                }
            }
        }
    }
}
