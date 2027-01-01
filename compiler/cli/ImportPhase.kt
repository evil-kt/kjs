@file:OptIn(org.jetbrains.kotlin.CoreEnvironmentDeprecation::class,
    org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class,org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)

package dev.kjs.query

import dev.kjs.cli.Frontend
import org.jetbrains.kotlin.cli.*
import org.jetbrains.kotlin.cli.common.*
import org.jetbrains.kotlin.library.loader.KlibPlatformChecker
import org.jetbrains.kotlin.cli.jvm.compiler.*
import org.jetbrains.kotlin.cli.pipeline.*
import org.jetbrains.kotlin.cli.pipeline.web.WebFrontendPipelineArtifact
import org.jetbrains.kotlin.config.*
import org.jetbrains.kotlin.fir.*
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.declarations.builder.buildImport
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.types.builder.*
import org.jetbrains.kotlin.fir.types.impl.FirTypeArgumentListImpl
import org.jetbrains.kotlin.fir.types.impl.FirQualifierPartImpl
import org.jetbrains.kotlin.fir.visitors.FirTransformer
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.types.Variance
import org.jetbrains.kotlin.fir.extensions.*
import org.jetbrains.kotlin.fir.pipeline.*
import org.jetbrains.kotlin.ir.backend.js.loadWebKlibs
import org.jetbrains.kotlin.js.config.*
import org.jetbrains.kotlin.name.Name
import org.jetbrains.kotlin.util.PhaseType

// Optional observer in the CLI distribution. Only the version-matched K2
// adapter sees native objects, synchronously, before the IR handoff.
internal fun interface FirObserver {
    fun capture(module: String, files: List<FirFile>, output: String)
}

internal class ImportPhase(private val messages:Frontend.Messages):PipelinePhase<ConfigurationPipelineArtifact,WebFrontendPipelineArtifact>(
    "KjsImports",postActions=setOf(PerformanceNotifications.AnalysisFinished,CheckCompilationErrors.CheckDiagnosticCollector)) {
    override fun executePhase(input:ConfigurationPipelineArtifact):WebFrontendPipelineArtifact {
        val config=input.configuration
        val env=KotlinCoreEnvironment.createForProduction(input.rootDisposable,config,EnvironmentConfigFiles.JS_CONFIG_FILES)
        config.perfManager?.apply {
            notifyCurrentPhaseFinishedIfNeeded()
            notifyPhaseStarted(PhaseType.Analysis)
        }
        val sources=collectSources(config,env.toVfsBasedProjectEnvironment())
        val libraries=loadWebKlibs(config,KlibPlatformChecker.JS).all
        val name=Name.special("<"+checkNotNull(config.moduleName)+">")
        val dependencies=DependencyListForCliModule.build(name) {
            dependencies(config.libraries)
            friendDependencies(config.friendLibraries)
        }
        @Suppress("UNCHECKED_CAST")
        val plugins=config.extensionsStorage!![FirExtensionRegistrarAdapter] as List<FirExtensionRegistrar>
        val sessions=prepareJsSessions(sources.commonSources+sources.platformSources,config,name,libraries,dependencies,
            plugins,sources.isCommonSourceForLt,sources.fileBelongsToModuleForLt,null)
        val collector=config.diagnosticsCollector
        val outputs=sessions.map { (session,files)->
            val fir=session.readSourceFiles(files,collector)
            prepareAliases(fir,emptyList())
            resolveAndCheckFir(session,fir,collector)
        }
        outputs.runPlatformCheckers(collector)
        if (collector.hasErrors) messages.collect(collector,outputs.flatMap { it.fir })
        else System.getProperty("kjs.kmrOutput")?.let { output ->
            java.util.ServiceLoader.load(FirObserver::class.java).single()
                .capture(checkNotNull(config.moduleName), outputs.flatMap { it.fir }, output)
        }
        return WebFrontendPipelineArtifact(AllModulesFrontendOutput(outputs),config,libraries,
            config.hasMessageCollectorErrors() || collector.hasErrors)
    }
}

// Expand only imported TS aliases. This step runs on the parsed FIR, so
// literals, comments and nested type arguments never need text rewriting.
internal fun prepareAliases(files:List<FirFile>,clean:List<FirFile>) {
    val paths=Inference.paths
    if(paths.isNotEmpty()) for(file in files) file.transformChildren(object:FirTransformer<Unit>() {
        override fun <E:FirElement> transformElement(element:E,data:Unit) = element
        override fun transformImport(firImport:FirImport,data:Unit):FirImport {
            val path=firImport.importedFqName ?: return firImport
            val pkg=if (firImport.isAllUnder) path else path.parent()
            val safe=paths[pkg.asString()]?.let(::FqName) ?: return firImport
            return buildImport {
                source=firImport.source
                isAllUnder=firImport.isAllUnder
                aliasName=firImport.aliasName
                aliasSource=firImport.aliasSource
                importedFqName=if(isAllUnder) safe else safe.child(path.shortName())
            }
        }
    },Unit)
    val registry=Inference.cli.projection
    if (registry.editorNames.isEmpty()) return
    val aliases=(files+clean).flatMap { it.declarations.filterIsInstance<FirTypeAlias>() }.mapNotNull { alias->
        val resolved=alias.expandedTypeRef as? FirResolvedTypeRef
        if (resolved!=null) return@mapNotNull resolved.coneType.classId?.editorRow()?.let { alias.symbol.classId.asSingleFqName() to it }
        val target=alias.expandedTypeRef as? FirUserTypeRef ?: return@mapNotNull null
        val path=target.qualifier.map { it.name.asString() }
        val id=path.dropLast(1).lastOrNull() ?: return@mapNotNull null
        if (!path.joinToString(".").startsWith(EDITOR_TYPES) || id !in registry.editorNames) return@mapNotNull null
        alias.symbol.classId.asSingleFqName() to id
    }.toMap()
    if (aliases.isEmpty()) return
    val shadowed=(files+clean).flatMap { file -> file.declarations.filterIsInstance<FirClassLikeDeclaration>()
        .map { it.symbol.classId.asSingleFqName() } }.toSet()
    for(file in files) {
        val imports=file.imports.filterNot { it.isAllUnder }.groupBy { it.aliasName ?: it.importedFqName?.shortName() }
        val packages=file.imports.filter { it.isAllUnder }.mapNotNull { it.importedFqName }
        val pkg=file.packageDirective.packageFqName
        val shadow=mutableListOf<Name>()
        fun key(ref:FirUserTypeRef):String? {
            val path=ref.qualifier
            if (path.isEmpty() || path.first().name in shadow) return null
            if (path.size!=1) return aliases[FqName.fromSegments(path.map { it.name.asString() })]
            val name=path.single().name
            val direct=imports[name]
            if (direct!=null) return aliases[direct.singleOrNull()?.importedFqName]
            if (pkg.child(name) in shadowed) return aliases[pkg.child(name)]
            return packages.mapNotNull { aliases[it.child(name)] }.distinct().singleOrNull()
        }
        file.transformChildren(object:FirTransformer<Unit>() {
            override fun <E:FirElement> transformElement(element:E,data:Unit):E {
                // A local type parameter or nested classifier can hide a
                // same-named import. Leave its arity and meaning to K2.
                val depth=shadow.size
                if (element is FirTypeParameterRefsOwner)
                    for (p in element.typeParameters) if (p is FirTypeParameter) shadow.add(p.name)
                if (element is FirRegularClass)
                    for (d in element.declarations) if (d is FirClassLikeDeclaration) shadow.add(d.symbol.classId.shortClassName)
                element.transformChildren(this,data)
                while (shadow.size>depth) shadow.removeAt(shadow.lastIndex)
                return element
            }
            override fun transformUserTypeRef(userTypeRef:FirUserTypeRef,data:Unit):FirTypeRef {
                userTypeRef.transformChildren(this,data)
                val id=key(userTypeRef) ?: return userTypeRef
                return expand(userTypeRef,id,registry) ?: userTypeRef
            }
        },Unit)
    }
}

private fun expand(ref:FirUserTypeRef,id:String,r:TypeProjection):FirTypeRef? {
    if (ref.annotations.isNotEmpty()) return null
    val end=ref.qualifier.last()
    val args=end.typeArgumentList.typeArguments
    val variables=List(args.size) { TsType("kotlin","dev.kjs.editor.param.T"+it) }
    val defaults=try { r.named.arguments(id,variables).orEmpty() } catch (_:NoRule) { return null }
    if (args.size+defaults.size!=r.arity(id)) return null
    fun withArgs(parts:List<FirQualifierPart>,values:List<org.jetbrains.kotlin.fir.types.FirTypeProjection>,nullable:Boolean) =
        buildUserTypeRef {
            source=ref.source
            isMarkedNullable=nullable
            val last=parts.last()
            val list=FirTypeArgumentListImpl(last.typeArgumentList.source).also { it.typeArguments.addAll(values) }
            qualifier.addAll(parts.dropLast(1))
            qualifier.add(FirQualifierPartImpl(last.source,last.name,list))
        }
    fun type(t:TsType,nullable:Boolean=false):FirTypeRef? {
        if(t.kind=="nullable") return type(t.only,true)
        if(t.kind=="kotlin" && t.text.startsWith("dev.kjs.editor.param.T")) {
            val arg=(args.getOrNull(t.text.substringAfterLast("T").toInt()) as? FirTypeProjectionWithVariance)?.typeRef ?: return null
            if (!nullable) return arg
            if (arg !is FirUserTypeRef) return null
            return withArgs(arg.qualifier,arg.qualifier.last().typeArgumentList.typeArguments,true)
        }
        val klass=when(t.kind) {
            "string" -> "kotlin.String"
            "number" -> "kotlin.Double"
            "boolean" -> "kotlin.Boolean"
            "unknown","dynamic" -> "kotlin.Any"
            "void" -> "kotlin.Unit"
            "array","readonlyArray" -> "kotlin.Array"
            "function" -> "kotlin.Function"+(t.parts.size-1)
            "jsMap","readonlyMap","jsSet","readonlySet" -> t.collectionClass()
            "promise","promiseLike","asyncIterable","iterable","iterator","iterableIterator" -> t.containerClass().asSingleFqName().asString()
            else -> return null
        }
        val params=when {
            t.kind=="function" || t.isHashCollection || t.isContainer -> t.parts
            t.kind in setOf("array","readonlyArray") -> listOf(t[0])
            else -> emptyList()
        }
        val values=params.map { child ->
            val value=type(child) ?: return null
            buildTypeProjectionWithVariance {
                source=ref.source
                typeRef=value
                variance=if (t.kind=="readonlyArray") Variance.OUT_VARIANCE else Variance.INVARIANT
            }
        }
        val path=FqName(klass).pathSegments().map { FirQualifierPartImpl(ref.source,it,FirTypeArgumentListImpl(null)) }
        return withArgs(path,values,nullable || t.kind in setOf("unknown","dynamic"))
    }
    val native=try { r.named.nativeAlias(id,variables+defaults) } catch (_:NoRule) { null }
    if(native!=null) return type(native,ref.isMarkedNullable)
    if(defaults.isEmpty()) return null
    val extra=defaults.map { arg->
        val value=type(arg) ?: return null
        buildTypeProjectionWithVariance { source=ref.source; typeRef=value; variance=Variance.INVARIANT }
    }
    return withArgs(ref.qualifier,args+extra,ref.isMarkedNullable)
}
