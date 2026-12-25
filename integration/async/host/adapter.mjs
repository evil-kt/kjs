import {join} from "node:path"
export default {
 name:"events",
 resolveId({specifier,roots}) { if (specifier==="events.mjs") return join(roots[0],specifier) },
 load() {return {exports:{default:{}}}},
 lowerings:{listen:{adapter:"events.attach",context:"dev.kjs.coroutines.JsTaskScope",
    callbacks:{onSave:{scope:"context",waits:false,handlesRejection:true}}}},
 generate(){
   return {invoke:{operation:"listen",parameters:[
     {name:"onSave",type:["function","",["string",""],["void",""]]}
   ]}}
 },
 kotlin:`package events

import kotlin.js.Promise
import dev.kjs.jsinfer
import dev.kjs.coroutines.JsTaskScope
import kotlinx.coroutines.await

internal fun attach(component:jsinfer, owner:JsTaskScope, props:dynamic, suspended:dynamic) {
    val bus = component.asDynamic()
    val handler = owner.listener<String>({ bus.error(it) }) { value ->
        val returned = if (suspended.onSave == true)
            props.onSave.unsafeCast<suspend (String) -> Any?>()(value)
        else props.onSave(value)
        Promise.resolve<dynamic>(returned).await()
    }
    bus.on(handler)
    owner.onDispose { bus.off(handler) }
}
`
}
