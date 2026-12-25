package dev.kjs.query

import com.intellij.codeInsight.completion.*
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.util.UserDataHolderBase
import com.intellij.psi.PsiFile
import java.lang.reflect.Proxy

// The contributors, PSI, indices and editor are real. Only supply the
// process and offsets that the popup UI normally creates for them.
internal fun editorParameters(file: PsiFile, editor: Editor, offset: Int, positionFile: PsiFile = file): CompletionParameters {
    val data = UserDataHolderBase()
    val offsets = OffsetMap(editor.document)
    offsets.addOffset(CompletionInitializationContext.START_OFFSET, offset)
    offsets.addOffset(CompletionInitializationContext.SELECTION_END_OFFSET, offset)
    val position = checkNotNull(positionFile.findElementAt(offset))
    offsets.addOffset(CompletionInitializationContext.IDENTIFIER_END_OFFSET,position.textRange.endOffset)
    var parameters: CompletionParameters? = null
    val kind = CompletionProcessEx::class.java
    val proc = Proxy.newProxyInstance(kind.classLoader,arrayOf(kind)) { proxy,method,args ->
        when (method.name) {
            "getEditor" -> editor
            "getCaret" -> editor.caretModel.currentCaret
            "getProject" -> file.project
            "getHostOffsets" -> OffsetsInFile(file,offsets)
            "getOffsetMap" -> offsets
            "getParameters" -> parameters
            "isAutopopupCompletion" -> false
            "getUserData","putUserData","putUserDataIfAbsent","replace" -> method.invoke(data,*(args?:emptyArray()))
            "hashCode" -> System.identityHashCode(proxy)
            "equals" -> args!![0]===proxy
            "toString" -> "kjs completion test"
            else -> null
        }
    } as CompletionProcessEx
    parameters = CompletionParameters(position,file,CompletionType.BASIC,offset,1,editor,proc)
    return parameters
}
