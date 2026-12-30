package dev.evilkt.kmr.type

interface DeclarationContainer {
    val declarations: List<Declaration>
}

/** One logical source unit. An import or re-export can refer to a declaration in another file. */
data class KFile(
    val id: String,
    override val declarations: List<Declaration> = emptyList(),
    val imports: List<Binding> = emptyList(),
    val exports: List<Binding> = emptyList()
) : DeclarationContainer

interface Declaration {
    val id: SymbolId
    val name: String
}

data class ClassDeclaration(
    override val id: SymbolId,
    override val name: String,
    val typeParameterCount: Int = 0,
    val supertypes: List<KType> = emptyList(),
    override val declarations: List<Declaration> = emptyList()
) : Declaration, DeclarationContainer

interface CallableDeclaration : Declaration {
    val result: KType
    val typeParameterCount: Int
    val extensionReceiver: KType?
    val overrides: Set<SymbolId>
}

data class FunctionDeclaration(
    override val id: SymbolId,
    override val name: String,
    override val result: KType,
    val parameters: List<KType> = emptyList(),
    override val typeParameterCount: Int = 0,
    override val extensionReceiver: KType? = null,
    override val overrides: Set<SymbolId> = emptySet()
) : CallableDeclaration

data class PropertyDeclaration(
    override val id: SymbolId,
    override val name: String,
    override val result: KType,
    val writeType: KType? = null,
    override val typeParameterCount: Int = 0,
    override val extensionReceiver: KType? = null,
    override val overrides: Set<SymbolId> = emptySet()
) : CallableDeclaration

/** A use-site view. Alias, receivers and type arguments never change the source declaration. */
data class Binding(
    val declaration: Declaration,
    val name: String = declaration.name,
    val dispatchReceiver: KType? = null,
    val extensionReceiver: KType? = null,
    val substitution: TypeSubstitution = TypeSubstitution()
) {
    val resultType: KType? get() = (declaration as? CallableDeclaration)?.result?.let(substitution::apply)
    val writeType: KType? get() = (declaration as? PropertyDeclaration)?.writeType?.let(substitution::apply)
    val parameterTypes: List<KType> get() =
        (declaration as? FunctionDeclaration)?.parameters.orEmpty().map(substitution::apply)
}
