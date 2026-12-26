@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class,
    org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)
package dev.kjs.query

import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.descriptors.Visibilities
import org.jetbrains.kotlin.diagnostics.DiagnosticReporter
import org.jetbrains.kotlin.diagnostics.reportOn
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.analysis.checkers.MppCheckerKind
import org.jetbrains.kotlin.fir.analysis.checkers.context.CheckerContext
import org.jetbrains.kotlin.fir.analysis.checkers.declaration.DeclarationCheckers
import org.jetbrains.kotlin.fir.analysis.checkers.declaration.FirDeclarationChecker
import org.jetbrains.kotlin.fir.analysis.diagnostics.FirErrors
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.resolve.providers.symbolProvider
import org.jetbrains.kotlin.fir.symbols.impl.FirRegularClassSymbol
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.name.Name

internal val jsNameId = ClassId.topLevel(FqName("kotlin.js.JsName"))
internal fun nativePropertyName(name: String): Boolean =
    name !in setOf("constructor","__proto__","prototype","equals","hashCode","toString") &&
        name.isNotEmpty() && (name.first().isLetter() || name.first() in "_$") &&
        name.all { it.isLetterOrDigit() || it in "_$" }

internal fun FirSession.hasNativeLists(): Boolean {
    val id = ClassId.topLevel(FqName("kotlin.collections.ArrayList"))
    val symbol = symbolProvider.getClassLikeSymbolByClassId(id) as? FirRegularClassSymbol ?: return false
    return symbol.resolvedSuperTypes.any { it.classId?.asSingleFqName()?.asString() == "kotlin.js.collections.JsArray" }
}

private val hideId = ClassId.topLevel(FqName("dev.kjs.JsIgnore"))
private val ignoreId = ClassId.topLevel(FqName("kotlin.js.JsExport")).createNestedClassId(Name.identifier("Ignore"))

private fun FirCallableDeclaration.explicitName(session: FirSession): String? =
    with(session) { getAnnotationByClassId(jsNameId,session)?.getStringArgument(Name.identifier("name")) }

internal fun FirProperty.publicJsName(session: FirSession): String? {
    if (status.visibility != Visibilities.Public || receiverParameter != null ||
        getAnnotationByClassId(ignoreId,session) != null || getAnnotationByClassId(hideId,session) != null) return null
    return explicitName(session) ?: name.asString().takeIf(::nativePropertyName)
}

// Run before IR. The normal JS clash checker has no knowledge of the
// additional names that kjs supplies for public properties.
internal object NativeNameChecks : DeclarationCheckers() {
    override val propertyCheckers = setOf(object:FirDeclarationChecker<FirProperty>(MppCheckerKind.Common) {
        context(context: CheckerContext, reporter: DiagnosticReporter)
        override fun check(declaration: FirProperty) {
            val value=declaration.initializer ?: return
            val target=(declaration.returnTypeRef as? FirResolvedTypeRef)?.coneType ?: return
            checkResize(target,value,reporter,context)
            if (target.classId!=inferId) return
            val expected=target.attributes[TsView::class] ?: return
            val actual=value.resolvedType.effectiveView(expected.registry,context.session) ?: return
            if (!actual.isSubtypeOf(expected))
                reporter.reportOn(value.source,FirErrors.UNSUPPORTED,"Type mismatch: expected $expected, actual $actual")
        }
    })
    override val regularClassCheckers = setOf(object : FirDeclarationChecker<FirRegularClass>(MppCheckerKind.Common) {
        context(context: CheckerContext, reporter: DiagnosticReporter)
        override fun check(declaration: FirRegularClass) {
            if (!declaration.origin.fromSource || declaration.classKind != ClassKind.CLASS ||
                declaration.status.isExternal || declaration.status.isInline || declaration.status.isExpect) return
            val session = context.session
            val names = mutableMapOf<String,String>()
            val visited = mutableSetOf<ClassId>()
            fun collect(owner: FirRegularClass) {
                if (!visited.add(owner.symbol.classId)) return
                for (type in owner.superTypeRefs) {
                    val id = (type as? FirResolvedTypeRef)?.coneType?.classId ?: continue
                    if (id.packageFqName.asString() == "kotlin") continue
                    val parent = session.symbolProvider.getClassLikeSymbolByClassId(id) as? FirRegularClassSymbol ?: continue
                    if (parent.fir.origin.fromSource) collect(parent.fir)
                }
                for (member in owner.declarations) {
                    val key = when (member) {
                        is FirProperty -> member.publicJsName(session)
                        is FirFunction -> member.explicitName(session)
                        else -> null
                    } ?: continue
                    val name = (member as FirCallableDeclaration).symbol.callableId?.callableName?.asString() ?: continue
                    val previous = names.put(key, name)
                    if (owner === declaration && previous != null && previous != name)
                        reporter.reportOn(member.source, FirErrors.UNSUPPORTED,
                            "JS property '$key' conflicts between '$previous' and '$name' in ${declaration.name}. Use distinct @JsName values.")
                }
            }
            collect(declaration)
        }
    })
}
