// KSharp: modified for a CLR-only Rider frontend. See licenses/NOTICE.txt.
/*
 * Copyright 2010-2026 JetBrains s.r.o. and Kotlin Programming Language contributors.
 * Use of this source code is governed by the Apache 2.0 license that can be found in the license/LICENSE.txt file.
 */

package org.jetbrains.kotlin.psi

import com.intellij.psi.FileViewProvider
import com.intellij.psi.tree.TokenSet
import org.jetbrains.kotlin.KtNodeTypes
import org.jetbrains.kotlin.psi.stubs.elements.KtTokenSets

/**
 * The root of the PSI tree for a Kotlin source or script file.
 *
 * A [KtFile] holds the file's package directive, imports, and top-level declarations (see [KtCommonFile] for that shared structure). On top
 * of that, it implements the platform's [PsiClassOwner], so it can expose the file's Kotlin declarations to Java-facing tooling as
 * [PsiClass]es (for example, the file facade class and top-level class declarations).
 *
 * Obtain the containing file of any [KtElement] via [KtPureElement.getContainingKtFile].
 */
@SubclassOptInRequired(KtImplementationDetail::class)
open class KtFile(viewProvider: FileViewProvider, isCompiled: Boolean) : @Suppress("DEPRECATION") KtCommonFile(viewProvider, isCompiled) {
    override fun <R, D> accept(visitor: KtVisitor<R, D>, data: D): R {
        return visitor.visitKtFile(this, data)
    }

    companion object {
        /**
         * The stub element types that may appear as top-level members of a Kotlin file: all declaration types plus scripts.
         */
        val FILE_DECLARATION_TYPES = TokenSet.orSet(KtTokenSets.DECLARATION_TYPES, TokenSet.create(KtNodeTypes.SCRIPT))
    }
}
