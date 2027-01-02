// KSharp: modified for a CLR-only Rider frontend. See licenses/NOTICE.txt.
/*
 * Copyright 2010-2026 JetBrains s.r.o. and Kotlin Programming Language contributors.
 * Use of this source code is governed by the Apache 2.0 license that can be found in the license/LICENSE.txt file.
 */

@file:OptIn(KtIdeApi::class)

package org.jetbrains.kotlin.psi

import com.intellij.lang.ASTNode
import org.jetbrains.kotlin.KtNodeTypes
import org.jetbrains.kotlin.KtStubBasedElementTypes
import org.jetbrains.kotlin.lexer.KtModifierKeywordToken
import org.jetbrains.kotlin.psi.stubs.KotlinConstructorStub

/**
 * Represents a primary constructor explicitly declared in a class header.
 *
 * ### Example:
 *
 * ```kotlin
 * class Person constructor(val name: String)
 * //           ^___________________________^
 * ```
 */
@OptIn(KtImplementationDetail::class)
class KtPrimaryConstructor : KtConstructor<KtPrimaryConstructor> {
    @KtImplementationDetail
    constructor(node: ASTNode) : super(node)

    @KtImplementationDetail
    constructor(stub: KotlinConstructorStub<KtPrimaryConstructor>) : super(stub, KtNodeTypes.PRIMARY_CONSTRUCTOR)

    override fun <R, D> accept(visitor: KtVisitor<R, D>, data: D) = visitor.visitPrimaryConstructor(this, data)

    override fun getContainingClassOrObject() = parent as KtClassOrObject

    @Deprecated(
        message = "Use removeRedundantConstructorKeyword() instead",
        replaceWith = ReplaceWith(
            "this.removeRedundantConstructorKeyword()",
            "org.jetbrains.kotlin.idea.base.psi.removeRedundantConstructorKeyword",
        ),
        level = DeprecationLevel.ERROR,
    )
    fun removeRedundantConstructorKeywordAndSpace() {
        KtPsiMutationService.getInstance().removeRedundantConstructorKeyword(this)
    }

    /** Always `false`: a primary constructor has no body and therefore never carries a contract. */
    override fun mayHaveContract(): Boolean = false
}
