@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class,
    org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)
package dev.kjs.query

import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.descriptors.Visibilities
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.extensions.FirSupertypeGenerationExtension
import org.jetbrains.kotlin.fir.expressions.FirAnnotationCall
import org.jetbrains.kotlin.fir.expressions.FirLiteralExpression
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.StandardClassIds
import org.jetbrains.kotlin.psi
import org.jetbrains.kotlin.psi.KtAnnotationEntry
import org.jetbrains.kotlin.psi.KtStringTemplateExpression
import org.jetbrains.kotlin.psi.KtLiteralStringTemplateEntry

internal class EditorSupertypes(session:FirSession,private val registrar:ProjectRegistrar):FirSupertypeGenerationExtension(session) {
    override fun needTransformSupertypes(declaration:FirClassLikeDeclaration) =
        declaration is FirRegularClass && declaration.origin.fromSource && declaration.classKind==ClassKind.CLASS &&
            !declaration.status.isExternal && !declaration.status.isInline && declaration.typeParameters.isEmpty() &&
            !declaration.isLocal && !declaration.symbol.classId.isNestedClass

    override fun computeAdditionalSupertypes(classLikeDeclaration:FirClassLikeDeclaration,
        resolvedSupertypes:List<FirResolvedTypeRef>,typeResolver:TypeResolveService):List<ConeKotlinType> {
        val cls=classLikeDeclaration as? FirRegularClass ?: return emptyList()
        if (resolvedSupertypes.any { it.coneType.classId!=StandardClassIds.Any }) return emptyList()
        val r=registrar.client(session)?.projection ?: return emptyList()
        val names=r.named.structural
        if (names.isEmpty()) return emptyList()
        // Supertypes are resolved before status and bodies. Resolve only
        // explicit user types here, never trigger a second body resolve.
        fun resolve(ref:FirTypeRef)=when(ref) {
            is FirResolvedTypeRef -> ref
            is FirUserTypeRef -> typeResolver.resolveUserType(ref)
            else -> null
        }?.coneType
        val fields=cls.declarations.filterIsInstance<FirProperty>().mapNotNull { p->
            if (p.status.visibility !in listOf(Visibilities.Public,Visibilities.Unknown) || p.receiverParameter!=null) return@mapNotNull null
            var name=p.name.asString()
            for (annotation in p.annotations) {
                val key=resolve(annotation.annotationTypeRef)?.classId ?: return@mapNotNull null
                when (key.asSingleFqName().asString()) {
                    "dev.kjs.JsIgnore","kotlin.js.JsExport.Ignore" -> return@mapNotNull null
                    "kotlin.js.JsName" -> {
                        val arg=(annotation as? FirAnnotationCall)?.argumentList?.arguments?.singleOrNull()
                        // K2 can still have a lazy argument here. Read only a
                        // plain string token on the resolved JS annotation.
                        val literal=(annotation.source?.psi as? KtAnnotationEntry)
                            ?.valueArguments?.singleOrNull()?.getArgumentExpression() as? KtStringTemplateExpression
                        name=(arg as? FirLiteralExpression)?.value as? String
                            ?: (literal?.entries?.singleOrNull() as? KtLiteralStringTemplateEntry)?.text
                            ?: return@mapNotNull null
                    }
                }
            }
            if (!nativePropertyName(name)) return@mapNotNull null
            val type=resolve(p.returnTypeRef) ?: return@mapNotNull null
            val value=try { typed(type) } catch (_:IllegalArgumentException) { return@mapNotNull null }
            field(name,value,p.isVar && p.setter?.status?.visibility in listOf(Visibilities.Public,Visibilities.Unknown))
        }
        if (fields.isEmpty() || fields.distinctBy { it.text }.size!=fields.size) return emptyList()
        val data=TsType("kotlin",cls.symbol.classId.asSingleFqName().asString(),listOf(TsType("record",parts=fields)))
        return names.mapNotNull { key->
            try {
                if (TypeOperations(r.plan,r.rows).assignable(data,r.argumentType(TsType("shape",key))))
                    r.namedClass(key,false).constructClassLikeType(emptyArray(),false)
                else null
            } catch (_:NoRule) { null }
        }
    }
}
