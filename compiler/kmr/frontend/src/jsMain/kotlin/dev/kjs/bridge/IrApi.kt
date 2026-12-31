@file:OptIn(ExperimentalJsExport::class)

package dev.kjs.bridge

import dev.evilkt.kmr.ir.compileToIr
import dev.evilkt.kmr.resolve.LibraryPlatform
import org.jetbrains.kotlin.descriptors.*
import org.jetbrains.kotlin.ir.*
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.symbols.*
import org.jetbrains.kotlin.ir.types.*
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.name.Name

/**
 * Read-only ABI between an independently compiled JS frontend and its
 * consumers. Keep declarations and symbols opaque: comparing two references
 * must compare objects from the same FIR2IR session, even through cycles.
 * Lists cross the boundary as native arrays. No emitted code is cached here.
 */
@JsExport
fun resolveModule(input: dynamic, moduleName: String, platform: dynamic, libraries: Array<dynamic>): dynamic {
    val sources = linkedMapOf<String, String>()
    val keys: Array<String> = js("Array.from(input.keys())")
    for (path in keys) sources[path] = input.get(path) as String
    require(sources.isNotEmpty())
    require(platform == LibraryPlatform.JS) { "The KJS frontend only supports LibraryPlatform.JS" }
    return compileToIr(sources, moduleName, LibraryPlatform.JS, libraries.map { decodedLibrary(it) })
}

private fun invalid(value: Any?, key: String): Nothing =
    error("Unsupported IR access: ${value?.let { it::class.simpleName }}.$key")

@JsExport
fun matches(value: dynamic, classifier: String): Boolean = when (classifier) {
    "ClassKind" -> value is ClassKind
    "FqName" -> value is FqName
    "IrAnnotation" -> value is IrAnnotation
    "IrAnonymousInitializer" -> value is IrAnonymousInitializer
    "IrBlockBody" -> value is IrBlockBody
    "IrBranch" -> value is IrBranch
    "IrBreak" -> value is IrBreak
    "IrBreakContinue" -> value is IrBreakContinue
    "IrCall" -> value is IrCall
    "IrCatch" -> value is IrCatch
    "IrClass" -> value is IrClass
    "IrClassReference" -> value is IrClassReference
    "IrClassSymbol" -> value is IrClassSymbol
    "IrGetClass" -> value is IrGetClass
    "IrConst" -> value is IrConst
    "IrConstructor" -> value is IrConstructor
    "IrConstructorCall" -> value is IrConstructorCall
    "IrContainerExpression" -> value is IrContainerExpression
    "IrDeclaration" -> value is IrDeclaration
    "IrDeclarationParent" -> value is IrDeclarationParent
    "IrDeclarationWithAccessorsSymbol" -> value is IrDeclarationWithAccessorsSymbol
    "IrDeclarationWithName" -> value is IrDeclarationWithName
    "IrDeclarationWithVisibility" -> value is IrDeclarationWithVisibility
    "IrDelegatingConstructorCall" -> value is IrDelegatingConstructorCall
    "IrDoWhileLoop" -> value is IrDoWhileLoop
    "IrDynamicMemberExpression" -> value is IrDynamicMemberExpression
    "IrDynamicOperator" -> value is IrDynamicOperator
    "IrDynamicOperatorExpression" -> value is IrDynamicOperatorExpression
    "IrElement" -> value is IrElement
    "IrElseBranch" -> value is IrElseBranch
    "IrEnumConstructorCall" -> value is IrEnumConstructorCall
    "IrEnumEntry" -> value is IrEnumEntry
    "IrExpression" -> value is IrExpression
    "IrExpressionBody" -> value is IrExpressionBody
    "IrField" -> value is IrField
    "IrFieldAccessExpression" -> value is IrFieldAccessExpression
    "IrFile" -> value is IrFile
    "IrFileEntry" -> value is IrFileEntry
    "IrFunction" -> value is IrFunction
    "IrFunctionAccessExpression" -> value is IrFunctionAccessExpression
    "IrFunctionExpression" -> value is IrFunctionExpression
    "IrFunctionReference" -> value is IrFunctionReference
    "IrGetEnumValue" -> value is IrGetEnumValue
    "IrGetField" -> value is IrGetField
    "IrGetObjectValue" -> value is IrGetObjectValue
    "IrGetValue" -> value is IrGetValue
    "IrInstanceInitializerCall" -> value is IrInstanceInitializerCall
    "IrLocalDelegatedProperty" -> value is IrLocalDelegatedProperty
    "IrLoop" -> value is IrLoop
    "IrModuleFragment" -> value is IrModuleFragment
    "IrPackageFragment" -> value is IrPackageFragment
    "IrParameterKind" -> value is IrParameterKind
    "IrProperty" -> value is IrProperty
    "IrPropertySymbol" -> value is IrPropertySymbol
    "IrReturn" -> value is IrReturn
    "IrRichFunctionReference" -> value is IrRichFunctionReference
    "IrRichPropertyReference" -> value is IrRichPropertyReference
    "IrSetField" -> value is IrSetField
    "IrSetValue" -> value is IrSetValue
    "IrSimpleFunction" -> value is IrSimpleFunction
    "IrSimpleFunctionSymbol" -> value is IrSimpleFunctionSymbol
    "IrSpreadElement" -> value is IrSpreadElement
    "IrStatement" -> value is IrStatement
    "IrStringConcatenation" -> value is IrStringConcatenation
    "IrSymbol" -> value is IrSymbol
    "IrThrow" -> value is IrThrow
    "IrTry" -> value is IrTry
    "IrType" -> value is IrType
    "IrTypeAlias" -> value is IrTypeAlias
    "IrTypeOperator" -> value is IrTypeOperator
    "IrTypeOperatorCall" -> value is IrTypeOperatorCall
    "IrValueDeclaration" -> value is IrValueDeclaration
    "IrValueParameter" -> value is IrValueParameter
    "IrVararg" -> value is IrVararg
    "IrVariable" -> value is IrVariable
    "IrWhen" -> value is IrWhen
    "Name" -> value is Name
    "ValueArgumentsList" -> js("Array.isArray(value)") as Boolean
    else -> invalid(value, classifier)
}

@JsExport
fun constant(owner: String, name: String): dynamic = when (owner) {
    "ClassKind" -> ClassKind.valueOf(name)
    "Modality" -> Modality.valueOf(name)
    "IrParameterKind" -> IrParameterKind.valueOf(name)
    "IrTypeOperator" -> IrTypeOperator.valueOf(name)
    "IrDynamicOperator" -> IrDynamicOperator.valueOf(name)
    "LibraryPlatform" -> LibraryPlatform.valueOf(name)
    "Visibilities" -> when (name) {
        "Public" -> Visibilities.Public
        else -> invalid(owner, name)
    }
    "IrDeclarationOrigin" -> when (name) {
        "Companion" -> IrDeclarationOrigin.Companion
        else -> invalid(owner, name)
    }
    "IrConstKind" -> when (name) {
        "Null" -> IrConstKind.Null
        "String" -> IrConstKind.String
        "Char" -> IrConstKind.Char
        "Long" -> IrConstKind.Long
        else -> invalid(owner, name)
    }
    else -> invalid(owner, name)
}

@JsExport
fun read(receiver: Any?, key: String): dynamic {
    val result: Any? = when (key) {
        "annotations" -> (receiver as IrAnnotationContainer).annotations
        "argument" -> when (receiver) {
            is IrTypeOperatorCall -> receiver.argument
            is IrGetClass -> receiver.argument
            else -> invalid(receiver, key)
        }
        "arguments" -> when (receiver) {
            is IrMemberAccessExpression<*> -> receiver.arguments
            is IrDynamicOperatorExpression -> receiver.arguments
            is IrStringConcatenation -> receiver.arguments
            else -> invalid(receiver, key)
        }
        "backingField" -> (receiver as IrProperty).backingField
        "body" -> when (receiver) {
            is IrFunction -> receiver.body
            is IrAnonymousInitializer -> receiver.body
            is IrLoop -> receiver.body
            else -> invalid(receiver, key)
        }
        "boundValues" -> (receiver as IrRichCallableReference<*>).boundValues
        "branches" -> (receiver as IrWhen).branches
        "catchParameter" -> (receiver as IrCatch).catchParameter
        "catches" -> (receiver as IrTry).catches
        "classOrNull" -> (receiver as IrType).classOrNull
        "classSymbol" -> (receiver as IrInstanceInitializerCall).classSymbol
        "condition" -> when (receiver) {
            is IrLoop -> receiver.condition
            is IrBranch -> receiver.condition
            else -> invalid(receiver, key)
        }
        "correspondingPropertySymbol" -> when (receiver) {
            is IrSimpleFunction -> receiver.correspondingPropertySymbol
            is IrField -> receiver.correspondingPropertySymbol
            else -> invalid(receiver, key)
        }
        "isLateinit" -> when (receiver) {
            is IrProperty -> receiver.isLateinit
            is IrVariable -> receiver.isLateinit
            else -> invalid(receiver, key)
        }
        "declarations" -> (receiver as IrDeclarationContainer).declarations
        "defaultValue" -> (receiver as IrValueParameter).defaultValue
        "delegate" -> (receiver as IrLocalDelegatedProperty).delegate
        "dispatchReceiverParameter" -> (receiver as IrFunction).dispatchReceiverParameter
        "elements" -> (receiver as IrVararg).elements
        "expression" -> when (receiver) {
            is IrExpressionBody -> receiver.expression
            is IrSpreadElement -> receiver.expression
            else -> invalid(receiver, key)
        }
        "fileEntry" -> (receiver as IrFile).fileEntry
        "files" -> (receiver as IrModuleFragment).files
        "finallyExpression" -> (receiver as IrTry).finallyExpression
        "function" -> (receiver as IrFunctionExpression).function
        "getter" -> when (receiver) {
            is IrProperty -> receiver.getter
            is IrLocalDelegatedProperty -> receiver.getter
            else -> invalid(receiver, key)
        }
        "getterFunction" -> (receiver as IrRichPropertyReference).getterFunction
        "image" -> (receiver as IrDynamicOperator).image
        "initializer" -> when (receiver) {
            is IrField -> receiver.initializer
            is IrVariable -> receiver.initializer
            else -> invalid(receiver, key)
        }
        "initializerExpression" -> (receiver as IrEnumEntry).initializerExpression
        "invokeFunction" -> (receiver as IrRichFunctionReference).invokeFunction
        "isExternal" -> (receiver as IrPossiblyExternalDeclaration).isExternal
        "isFakeOverride" -> when (receiver) {
            is IrProperty -> receiver.isFakeOverride
            is IrSimpleFunction -> receiver.isFakeOverride
            else -> invalid(receiver, key)
        }
        "isInner" -> (receiver as IrClass).isInner
        "isPrimary" -> (receiver as IrConstructor).isPrimary
        "isSpecial" -> (receiver as Name).isSpecial
        "isSuspend" -> (receiver as IrSimpleFunction).isSuspend
        "isVar" -> when (receiver) {
            is IrProperty -> receiver.isVar
            is IrVariable -> receiver.isVar
            else -> invalid(receiver, key)
        }
        "kind" -> when (receiver) {
            is IrClass -> receiver.kind
            is IrValueParameter -> receiver.kind
            is IrConst -> receiver.kind
            else -> invalid(receiver, key)
        }
        "loop" -> (receiver as IrBreakContinue).loop
        "memberName" -> (receiver as IrDynamicMemberExpression).memberName
        "modality" -> (receiver as IrOverridableMember).modality
        "name" -> when (receiver) {
            is IrFileEntry -> receiver.name
            is IrDeclarationWithName -> receiver.name
            else -> invalid(receiver, key)
        }
        "operator" -> when (receiver) {
            is IrTypeOperatorCall -> receiver.operator
            is IrDynamicOperatorExpression -> receiver.operator
            else -> invalid(receiver, key)
        }
        "origin" -> (receiver as IrDeclaration).origin
        "overriddenSymbols" -> (receiver as IrSimpleFunction).overriddenSymbols
        "owner" -> (receiver as IrSymbol).owner
        "packageFqName" -> (receiver as IrPackageFragment).packageFqName
        "parameters" -> (receiver as IrFunction).parameters
        "parent" -> (receiver as IrDeclaration).parent
        "receiver" -> when (receiver) {
            is IrFieldAccessExpression -> receiver.receiver
            is IrDynamicMemberExpression -> receiver.receiver
            is IrDynamicOperatorExpression -> receiver.receiver
            else -> invalid(receiver, key)
        }
        "reflectionTargetSymbol" -> (receiver as IrRichCallableReference<*>).reflectionTargetSymbol
        "result" -> when (receiver) {
            is IrCatch -> receiver.result
            is IrBranch -> receiver.result
            else -> invalid(receiver, key)
        }
        "returnTargetSymbol" -> (receiver as IrReturn).returnTargetSymbol
        "setter" -> when (receiver) {
            is IrProperty -> receiver.setter
            is IrLocalDelegatedProperty -> receiver.setter
            else -> invalid(receiver, key)
        }
        "setterFunction" -> (receiver as IrRichPropertyReference).setterFunction
        "startOffset" -> (receiver as IrElement).startOffset
        "statements" -> when (receiver) {
            is IrBlockBody -> receiver.statements
            is IrContainerExpression -> receiver.statements
            else -> invalid(receiver, key)
        }
        "superQualifierSymbol" -> (receiver as IrCall).superQualifierSymbol
        "superTypes" -> (receiver as IrClass).superTypes
        "symbol" -> (receiver as IrDeclarationReference).symbol
        "thisReceiver" -> (receiver as IrClass).thisReceiver
        "tryResult" -> (receiver as IrTry).tryResult
        "type" -> when (receiver) {
            is IrExpression -> receiver.type
            is IrValueDeclaration -> receiver.type
            else -> invalid(receiver, key)
        }
        "typeArguments" -> (receiver as IrMemberAccessExpression<*>).typeArguments
        "typeOperand" -> (receiver as IrTypeOperatorCall).typeOperand
        "value" -> when (receiver) {
            is IrSetValue -> receiver.value
            is IrSetField -> receiver.value
            is IrReturn -> receiver.value
            is IrThrow -> receiver.value
            is IrConst -> receiver.value
            else -> invalid(receiver, key)
        }
        "varargElementType" -> (receiver as IrValueParameter).varargElementType
        "visibility" -> (receiver as IrDeclarationWithVisibility).visibility
        "DEFAULT_PROPERTY_ACCESSOR" -> IrDeclarationOrigin.DEFAULT_PROPERTY_ACCESSOR
        "ENUM_CLASS_SPECIAL_MEMBER" -> IrDeclarationOrigin.ENUM_CLASS_SPECIAL_MEMBER
        else -> invalid(receiver, key)
    }
    return when (result) {
        is List<*> -> result.toTypedArray()
        is Long -> result.toString()
        is Char -> result.toString()
        else -> result
    }
}

@JsExport
fun invokeMember(receiver: Any?, key: String, argument: Int): dynamic = when (key) {
    "isMarkedNullable" -> (receiver as IrType).isMarkedNullable()
    "asString" -> if (receiver is Name) receiver.asString() else (receiver as FqName).asString()
    "getColumnNumber" -> (receiver as IrFileEntry).getColumnNumber(argument)
    "getLineNumber" -> (receiver as IrFileEntry).getLineNumber(argument)
    else -> invalid(receiver, key)
}
