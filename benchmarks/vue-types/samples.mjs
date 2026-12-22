// Fixture choices for type-only measurements. All applications are checked
// in a strict TS Program before the Kotlin probe is allowed to see them.
const row = '{ id: number; name: string; active: boolean }'
const props = '{ title: { type: StringConstructor; required: true }; count: { type: NumberConstructor; default: 0 } }'
const argumentsByName = {
  App: "Element", AsyncComponentLoader: "V.DefineComponent", AsyncComponentOptions: "V.DefineComponent",
  ComputedGetter: "number", ComputedSetter: "number", ComputedRef: "number",
  CustomRefFactory: "number", DeepReadonly: row, Raw: row, Reactive: row, ShallowReactive: row,
  ShallowUnwrapRef: row, ToRef: "number", ToRefs: row, UnwrapNestedRefs: row, UnwrapRef: row,
  WritableComputedOptions: "number", WritableComputedRef: "number", Prop: "string", PropType: "string",
  ExtractPropTypes: props, ExtractDefaultPropTypes: props, ExtractPublicPropTypes: props,
  DefineProps: row + ', "active"', ModelRef: "string", EmitsToProps: '{ save: (n: number) => boolean }',
  ShortEmitsToObject: "{save: [number]}", ComponentOptionsBase: row + ", {}, {}, {}, {}, V.ComponentOptionsMixin, V.ComponentOptionsMixin, {}",
  InjectionKey: "string", DefineSetupFnComponent: row, CreateAppFunction: "Element",
  ComponentInstance: "V.DefineComponent", HydrationStrategyFactory: "number", Ref: "number",
  ReactiveEffect: "number", ReactiveEffectRunner: "number", ShallowRef: "number", TemplateRef: "HTMLInputElement",
  MaybeRef: "number", MaybeRefOrGetter: "number", WatchCallback: "number", WatchSource: "number",
  Component: row, ComponentPropsOptions: row, ComponentObjectPropsOptions: row,
  DirectiveBinding: "number", Directive: "HTMLElement, number", FunctionDirective: "HTMLElement, number",
  ObjectDirective: "HTMLElement, number", FunctionalComponent: row, Slot: row, SlotsType: "{default: {id:number}}",
  RendererOptions: "Node, Element", Renderer: "Element", RootRenderFunction: "Element",
  EmitFn: "{ save: (n:number)=>boolean }", DirectiveModifiers: '"trim" | "lazy"',
  FunctionPlugin: "[string]", ObjectPlugin: "[string]", Plugin: "[string]",
}

export function typeCases(entries) {
  const cases = []
  function add(x, args, scope) {
    const expr = "V." + x.name + (args ? "<" + args + ">" : "")
    if (cases.some(c => c.expr === expr)) return
    cases.push({ name: x.name, scope, expr, fn: "probe_" + scope + "_" + x.name, args: [] })
  }
  for (const x of entries.filter(x => x.type)) {
    if (x.requires && !argumentsByName[x.name]) throw Error("Missing type arguments for " + x.name)
    add(x, argumentsByName[x.name], "type")
    if (x.params && !x.requires) add(x, "", "defaults")
    if (["UnwrapRef","UnwrapNestedRefs","DeepReadonly","ShallowUnwrapRef","ToRef","Reactive","Ref",
         "MaybeRef","MaybeRefOrGetter","WatchSource","ComputedRef","WritableComputedRef","ToRefs","TemplateRef"].includes(x.name)) {
      for (const [tag,arg] of [["scalar","string"],["row",row],["nested","{ item: V.Ref<number>; title: string }"]]) add(x,arg,tag)
    }
  }
  return cases
}
