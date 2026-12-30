package dev.evilkt.kmr.compiler

import dev.evilkt.kmr.type.KType
import dev.evilkt.kmr.type.PropertyReferenceType

/** A resolved delegate convention, including library operators with no source in the module. */
data class PropertyOperator(val callable: String, val target: Span?)

data class PropertyDelegate(
    val expression: Span,
    val type: KType,
    val provideDelegate: PropertyOperator?,
    val getValue: PropertyOperator?,
    val setValue: PropertyOperator?
)

/** Source facts include lexical/private properties without adding them to exported member scopes. */
data class PropertyInfo(
    val origin: Span,
    val name: String,
    val type: KType,
    val mutable: Boolean,
    val delegate: PropertyDelegate?,
    val explicitGetter: Boolean
)

data class PropertyReference(
    val use: Span,
    val name: String,
    val target: Span?,
    val type: PropertyReferenceType
)
