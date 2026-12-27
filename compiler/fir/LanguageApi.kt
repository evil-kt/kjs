package dev.kjs.query

// ABI 1. The IDE owns these value types and interfaces. No FIR, PSI, service,
// file handles or class loaders are passed to the language implementation.
internal const val LANGUAGE_ABI = 1

internal interface LanguageRuntime {
    val abi: Int
    val typeIr: String
    fun create(input: LanguageInput, expand: (String, String?) -> TsType): TypeProjection
}

internal data class LanguageInput(
    val module: String,
    val imports: List<TsType>,
    val bindings: List<TsType>,
    val lowerings: Map<String,TsType>,
    val plan: TypePlan,
    val editorNames: Map<String,String>,
    val fullArity: Boolean
)

// These are control flow internal to partial evaluation. A missing rule is not a
// type error. Never turn unexpected exceptions, cancellation, or I/O into a miss.
internal class NoRule(val reason: String, val path: String = "-1") : RuntimeException(null, null, false, false)
internal class Mismatch(val path: String, val diagnostic: String) : RuntimeException(null, null, false, false)

internal typealias Vars = Map<String, TsType>

internal interface TypeRules {
    fun record(t: TsType): TsType
    fun result(t: TsType, vars: Vars, target: String?): TsType
    fun eval(t: TsType, vars: Vars = emptyMap()): TsType
    fun assignable(actual: TsType, expected: TsType): Boolean
}

internal interface NamedRules {
    val structural: Set<String>
    fun valueFor(id: String): String?
    fun catalog(rows: Collection<TsType>): TsType?
    fun arguments(id: String, supplied: List<TsType>): List<TsType>?
    fun violation(id: String, arguments: List<TsType?>): String?
    fun constructor(id: String, alias: String?): String?
    fun nativeAlias(key: String, args: List<TsType>): TsType?
    fun knows(id: String): Boolean
    fun generic(id: String): Boolean
    fun base(id: String): String
    fun applied(id: String): List<TsType>
    fun label(id: String): String?
    fun specialize(key: String, args: List<TsType>): String
    fun materialize(id: String)
}

// One instance per immutable environment snapshot, including the CLI. The
// host can read the live tables but only the selected engine interns rows.
internal interface TypeProjection {
    val plan: TypePlan
    val editorNames: Map<String,String>
    val fullArity: Boolean
    val named: NamedRules
    val rows: Map<String,TsType>
    val diagnosticOutlines: Map<String,TsType>
    val expandedMemberCount: Int
    val bindingRecords: BindingRecords
    val hasBindings: Boolean

    fun operations(): TypeRules
    fun evaluate(call: TypeCall, plan: TypePlan, partial: Boolean, exactOptional: Boolean): Outcome
    fun expectedKeys(plan: TypePlan, binding: Binding, argument: Int, path: List<String>): List<TsType>
    fun ignoresCallbackResult(binding: Binding, index: Int): Boolean
    fun invocation(id: String): List<KotlinBinding>?
    fun operation(name: String): TsType?
    fun isImported(id: String): Boolean
    fun owns(id: String): Boolean
    fun exported(id: String, defer: Boolean = false): TsType
    fun projectResult(t: TsType, partial: Boolean = false, dynamicResult: Boolean = false): TsType
    fun argumentType(view: TsType): TsType
    fun contains(id: String): Boolean
    fun hasDeclaration(id: String): Boolean
    fun hasDynamic(type: TsType, seen: MutableSet<String> = mutableSetOf()): Boolean
    fun failure(id: String, name: String?): String?
    fun member(id: String, name: String): TsType?
    fun indexedField(id: String, key: String?): TsType?
    fun row(id: String): TsType
    fun project(t: TsType, partial: Boolean = false): TsType
    fun reachable(arguments: List<TsType>): String
}
