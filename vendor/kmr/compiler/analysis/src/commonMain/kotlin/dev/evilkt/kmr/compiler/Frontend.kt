package dev.evilkt.kmr.compiler

import dev.evilkt.kmr.type.*

/** An external call or property access with no source span to navigate to in the module. */
data class LibraryAccess(
    val use: Span,
    val callable: String,
    val result: KType,
    val parameters: List<KType>
)

/** Indices into a Kotlin declaration's own type and value parameter lists, excluding receivers. */
data class InlineInfo(
    val reifiedParameters: List<Int> = emptyList(),
    val noinlineParameters: List<Int> = emptyList(),
    val crossinlineParameters: List<Int> = emptyList()
)

/** The lexical destination chosen by the language frontend, including labeled lambda exits. */
data class ReturnSite(val use: Span, val target: Span)

/** Executable signatures also cover private/local members and lambda bodies.
 * They are backend facts and do not add declarations to a public scope. */
data class FunctionShape(
    val origin: Span,
    val parameters: List<KType>,
    val result: KType,
    val suspending: Boolean = false,
    val lambda: Boolean = false,
    /** A declaration-site overload key shared with resolved callers, independent of source coordinates. */
    val signature: String? = null,
    val extensionReceiver: KType? = null,
    /** True only if FIR resolved the function's compile-time contract. */
    val hasContract: Boolean = false,
    /** Excludes platform expectations, external functions and abstract declarations. */
    val hasBody: Boolean = false,
    val expected: Boolean = false,
    val inlineInfo: InlineInfo? = null,
    val actual: Boolean = false
)

/** Parameter indices in source evaluation order. A vararg can occupy zero or more slots.
 * The element type is K2's inferred type at the call site, including caller type parameters. */
data class ArgumentLayout(
    val names: List<String>,
    val slots: List<Int>,
    val defaults: List<Int>,
    val varargIndex: Int = -1,
    val elementType: KType? = null
) {
    val omittedDefaults get() = defaults.filter { it !in slots }
}

data class CallSite(
    val use: Span,
    val target: Span?,
    val callable: String?,
    val result: KType,
    val receiver: KType?,
    val suspending: Boolean,
    val typeArguments: List<KType> = emptyList(),
    /** The original declaration, before call-site type substitution. */
    val signature: String? = null,
    /** FIR resolved an unqualified use against an implicit extension or dispatch receiver. */
    val implicitReceiver: Boolean = false,
    val inlineInfo: InlineInfo? = null,
    val arguments: ArgumentLayout? = null
)

data class ModuleInput(
    val name: String,
    val target: String,
    val sources: List<Source>,
    val bindings: List<Source> = emptyList(),
    val languageVersion: String? = null,
    val apiVersion: String? = null,
    val environment: TargetEnvironment = TargetEnvironment()
)

/** Per-module contribution. Headers enter the native frontend before body resolution. */
data class Contribution(
    val headers: List<Source> = emptyList(),
    val files: List<KFile> = emptyList(),
    val providers: List<ScopeProvider> = emptyList(),
    val relations: List<TypeRelation> = emptyList(),
    val inference: List<InferenceRule> = emptyList(),
    val names: NameResolutionRule = NameResolutionRule { _, defaults -> defaults },
    val projections: ProjectionProvider? = null
)

interface Platform {
    val id: String
    val apiVersion: Int get() = 1
    fun prepare(input: ModuleInput): Contribution
}

/**
 * Optional native capabilities supplied by trusted application code. These are
 * selected before language analysis, unlike Contribution's detached query rules.
 * Version and configurationKey must change when the extension's semantics change.
 */
interface FrontendExtension {
    val id: String
    val version: String
    val configurationKey: String get() = ""
}

interface PlatformWithExtensions : Platform {
    fun extensions(input: ModuleInput): List<FrontendExtension>
}

class Platforms(providers: Iterable<Platform>) {
    private val byId = buildMap {
        for (provider in providers) {
            require(provider.apiVersion == 1) { "Unsupported Platform API ${provider.apiVersion} for ${provider.id}" }
            require(provider.id.isNotBlank() && put(provider.id, provider) == null) {
                "Missing or duplicate Platform id '${provider.id}'"
            }
        }
    }
    val ids get() = byId.keys
    operator fun get(id: String): Platform =
        requireNotNull(byId[id]) { "Unknown Platform '$id'. Available: ${ids.sorted()}" }
}

/** A frontend may hold native state, but must detach all results before returning. */
fun interface LanguageFrontend {
    fun analyze(input: ModuleInput, headers: List<Source>): FrontendResult
}

/** Opt in explicitly. A plain LanguageFrontend must never silently drop native rules. */
interface ExtensibleFrontend : LanguageFrontend {
    fun analyze(input: ModuleInput, headers: List<Source>, extensions: List<FrontendExtension>): FrontendResult

    override fun analyze(input: ModuleInput, headers: List<Source>): FrontendResult =
        analyze(input, headers, emptyList())
}

data class FrontendResult(
    val files: List<KFile>,
    val diagnostics: List<Diagnostic> = emptyList(),
    val origins: Map<SymbolId, Span> = emptyMap(),
    val references: List<Reference> = emptyList(),
    val properties: List<PropertyInfo> = emptyList(),
    val propertyReferences: List<PropertyReference> = emptyList(),
    val libraryAccesses: List<LibraryAccess> = emptyList(),
    val functions: List<FunctionShape> = emptyList(),
    val calls: List<CallSite> = emptyList(),
    /** Result types of source expressions, including stable smart casts at a use site. */
    val expressionTypes: Map<Span, KType> = emptyMap(),
    /** Upper bounds are declaration facts, available even when a function body is reused. */
    val typeParameterBounds: Map<TypeParameter, List<KType>> = emptyMap(),
    val external: ExternalSnapshot = ExternalSnapshot.EMPTY,
    val returns: List<ReturnSite> = emptyList()
) {
    val successful get() = diagnostics.none { it.error }
}

class ModuleAnalysis(val input: ModuleInput, val result: FrontendResult, val types: TypeSystem,
                     val headers: List<Source> = emptyList())

class Frontend(private val platforms: Platforms, private val engine: LanguageFrontend) {
    fun analyze(input: ModuleInput): ModuleAnalysis {
        val provider = platforms[input.target]
        val platform = provider.prepare(input)
        val sources = input.sources + platform.headers
        require(input.sources.isNotEmpty()) { "No Kotlin sources for ${input.name}" }
        require(sources.distinctBy { it.path }.size == sources.size) { "Duplicate source path in ${input.name}" }
        val extensions = (provider as? PlatformWithExtensions)?.extensions(input).orEmpty()
        val data = if (extensions.isEmpty()) engine.analyze(input, platform.headers)
        else {
            require(engine is ExtensibleFrontend) { "Frontend for ${input.target} cannot install native extensions" }
            engine.analyze(input, platform.headers, extensions.toList())
        }
        val files = data.files + platform.files
        val types = TypeSystem(files, platform.providers, platform.names, platform.relations, platform.inference)
        val external = if (data.external !== ExternalSnapshot.EMPTY) data.external
            else platform.projections?.project(input, platform.headers, data) ?: data.external
        return ModuleAnalysis(input, data.copy(files = files, external = external), types, platform.headers)
    }
}
