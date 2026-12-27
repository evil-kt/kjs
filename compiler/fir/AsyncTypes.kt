package dev.kjs.query

import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName

internal val promiseId = ClassId.topLevel(FqName("kotlin.js.Promise"))
internal val thenableId = ClassId.topLevel(FqName("kotlin.js.JsPromiseLike"))
internal val asyncIterableId = ClassId.topLevel(FqName("kotlin.js.JsAsyncIterable"))
internal val iterationTypes = iterationNames.mapValues { ClassId.topLevel(FqName("kotlin.js."+it.value)) }
internal val suspendCallableName = Regex("""kotlin\.(?:coroutines\.SuspendFunction|reflect\.KSuspendFunction)\d+""")
internal val referenceName = Regex("""kotlin\.reflect\.KFunction\d+""")
internal fun TsType.containerClass() = when (kind) {
    "promise" -> promiseId
    "promiseLike" -> thenableId
    "asyncIterable" -> asyncIterableId
    else -> iterationTypes.getValue(kind)
}
