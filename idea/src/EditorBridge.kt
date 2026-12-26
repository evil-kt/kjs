package dev.kjs.query

import com.google.gson.GsonBuilder
import com.google.gson.JsonElement
import com.google.gson.JsonParser
import java.lang.reflect.InvocationTargetException

// Entry point of the detached project JVM, never executed inside IDEA.
object EditorBridge {
    private fun input(value:JsonElement):Any? = when {
        value.isJsonNull -> null
        value.isJsonArray -> value.asJsonArray.map(::input)
        value.isJsonObject -> value.asJsonObject.entrySet().associate { it.key to input(it.value) }
        value.asJsonPrimitive.isBoolean -> value.asBoolean
        value.asJsonPrimitive.isNumber -> value.asString.toIntOrNull() ?: value.asDouble
        else -> value.asString
    }

    @JvmStatic fun main(args:Array<String>) {
        val gson=GsonBuilder().serializeNulls().create()
        System.`in`.bufferedReader(Charsets.UTF_8).forEachLine { line ->
            val request=JsonParser.parseString(line).asJsonObject
            val response=linkedMapOf<String,Any?>("id" to request["id"].asLong)
            try {
                val type=Class.forName(request["owner"].asString)
                check(type.getMethod("protocolVersion").invoke(null)==1) { "Unsupported editor bridge protocol" }
                val method=type.getMethod(request["method"].asString, Map::class.java)
                response["value"]=method.invoke(null,input(request["data"]))
            } catch(e:Throwable) {
                val failure=(e as? InvocationTargetException)?.targetException ?: e
                response["error"]=failure.toString().take(512)
            }
            println(gson.toJson(response))
        }
    }
}
