// Test data only. No lists in this file are inputs to the declaration pass,
// candidate solver or K2 plugin.
const invalid=[]
function bad(names,js,kt=js){
  for (const api of names.split(" ")) {
    const name="bad"+invalid.length
    const expr="V."+api+"("+js+")"
    const invocation="dev.kjs.npm.vue."+api+"("+kt+")"
    invalid.push({name,api,expr,invocation})
  }
}
bad("createBaseVNode createBlock createElementBlock createElementVNode createVNode","false")
bad("createElementBlock",'"div", 1','"div", 1.0')
bad("createVNode",'"div", null, 1, "bad"','"div", null, 1.0, "bad"')
bad("createApp createSSRApp defineOptions",'{name: 10}','obj("name" to 10.0)')
bad("defineOptions",'{props: true}','obj("props" to true)')
bad("createApp",'{name: "x"}, "bad"','obj("name" to "x"), "bad"')
bad("defineProps","[true]","arrayOf(true)")
bad("defineExpose","true")
bad("callWithErrorHandling callWithAsyncErrorHandling","() => {}, null, 999","callback0, null, 999.0")
bad("callWithErrorHandling callWithAsyncErrorHandling","() => {}, true, 0","callback0, true, 0.0")
bad("handleError","false, null, 999","false, null, 999.0")
bad("handleError","false, 1, 0","false, 1.0, 0.0")
bad("h",'false, "hello"')
bad("h",'"div", null, () => "hello", "extra"','"div", null, callback1, "extra"')
bad("getCurrentInstance getCurrentScope getCurrentWatcher useShadowRoot nextTick useHost","true")
bad("onErrorCaptured",'() => "bad"','{ -> "bad" }')
bad("onRenderTracked onRenderTriggered","(x: string) => {}","callback2")
bad("onRenderTracked onRenderTriggered","() => {}, false","{ -> Unit }, false")
bad("queuePostFlushCb","false")
bad("provide",'"theme"')
bad("renderSlot",'{bad:1}, "default"','obj("bad" to 1.0), "default"')
bad("renderSlot","{}, true","obj(), true")
bad("useCssVars",'() => "red"',"callback1")
bad("withKeys","() => {}, [false]","{ -> Unit }, arrayOf(false)")
bad("withModifiers",'() => {}, ["no-such-modifier"]','{ -> Unit }, arrayOf("no-such-modifier")')
bad("cloneVNode","{patchFlag: 1}",'obj("patchFlag" to 1.0)')
bad("cloneVNode",'V.createTextVNode("x"), null, "bad"','dev.kjs.npm.vue.createTextVNode("x"), null, "bad"')
bad("createHydrationRenderer","{}","obj()")
bad("getTransitionRawChildren","[false]","arrayOf(false)")
bad("isMemoSame","{}, []","obj(), arrayOf<Any?>()")
bad("hydrate render",'V.createTextVNode("x"), false','dev.kjs.npm.vue.createTextVNode("x"), false')
bad("patchProp","false, 'x', null, null",'false, "x", null, null')
bad("setDevtoolsHook","false, {}","false, obj()")
bad("setTransitionHooks",'V.createTextVNode("x"), {}','dev.kjs.npm.vue.createTextVNode("x"), obj()')
bad("resolveTransitionHooks",'V.createTextVNode("x"), {}, V.useTransitionState(), false',
    'dev.kjs.npm.vue.createTextVNode("x"), obj(), dev.kjs.npm.vue.useTransitionState(), false')
bad("Transition",'{ mode: "no-such-mode" }, sample_transitionContext()',
    'obj("mode" to "no-such-mode"), dev.kjs.tables.sample_transitionContext()')
bad("withDirectives",'V.createTextVNode("x"), [true]','dev.kjs.npm.vue.createTextVNode("x"), arrayOf(true)')
bad("withMemo",'[], () => "bad", [], 0','arrayOf<Any?>(), callback1, arrayOf<Any?>(), 0.0')
// A cached, unprojectable result must never outrank a bad argument.
bad("compile compileToFunction","false")
bad("createSlots","{}, [true]","obj(), arrayOf(true)")
bad("useAttrs useSlots","true")
bad("guardReactiveProps mergeProps",'{ref_for: "bad"}','obj("ref_for" to "bad")')
bad("hydrateOnIdle",'"soon"')
bad("hydrateOnInteraction",'"no-such-event"')
bad("hydrateOnMediaQuery hydrateOnVisible normalizeProps toHandlers useCssModule","false")
bad("normalizeStyle resolveDynamicComponent","true, true")
bad("resolveComponent resolveDirective withScopeId","false")

const typed=[]
function use(names,decl){
  for (const api of names.split(" ")) typed.push({api,decl})
}
use("createBaseVNode createElementVNode createVNode createBlock createElementBlock cloneVNode h renderSlot withMemo withDirectives","val x: Double = @.patchFlag")
use("createApp createSSRApp","val x: String = @.version")
use("getCurrentInstance","val x: Double? = @?.uid")
use("getCurrentScope","val x: Boolean? = @?.active")
use("getCurrentWatcher","val x: Boolean? = @?.dirty")
use("getTransitionRawChildren","val x: Int = @.size")
use("isMemoSame","val x: Boolean = @")
use("withKeys withModifiers","val x: () -> Unit = @")
use("defineExpose defineOptions handleError onRenderTracked onRenderTriggered onErrorCaptured queuePostFlushCb provide useCssVars hydrate patchProp render setDevtoolsHook setTransitionHooks","val x: Unit = @")
export {invalid,typed}
