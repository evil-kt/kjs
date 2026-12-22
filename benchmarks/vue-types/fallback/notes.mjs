// Explanations for the named survey cases, used only to annotate a completed
// run. Membership of a result group is computed from the K2 logs.
export const groups={
  policy:{label:"求值与预计算",short:"求值顺序",color:"#006954"},
  facts:{label:"补足声明信息",short:"声明信息",color:"#25877a"},
  origin:{label:"保留上游类型",short:"上游身份",color:"#276795"},
  blocked:{label:"仅提前报错",short:"仍无法投影",color:"#a76318"},
  remain:{label:"仍需查询",short:"仍需 TS",color:"#98465c"}
}
export const notes=new Map()
function add(names,category,reason,explanation,boundary){
  for(const name of names.split(" ")){
    if(notes.has(name))throw Error("Duplicate note "+name)
    notes.set(name,{category,reason,explanation,boundary})
  }
}
add("createBaseVNode createBlock createElementBlock createElementVNode createVNode","policy","联合分支求值过早",
  "字符串已满足类型联合中的一支，原求值器还继续展开组件或特殊符号。匹配字符串后复用已准备好的 VNode 视图。",
  "每个已传参数都要独立检查。对象或组件形式的第一个参数还需要其他证据。")
add("getCurrentInstance getCurrentScope getCurrentWatcher useHost useShadowRoot","policy","可空返回值被排除",
  "返回类型与实参无关。原快照跳过所有联合。去掉 null 或 undefined 后只有一个类型，可以预先投影并保留缺失值来源。",
  "不能套用到不同对象组成的判别联合。深层成员可能仍需按需查询。")
add("nextTick","policy","无参重载已唯一",
  "只有一个签名接受零个参数，其返回值固定为 Promise<void>。直接取这个签名的声明返回值。",
  "带回调的重载还依赖 this、回调结果及 Promise<R>。不能把最后一个重载的 ReturnType 用在无参形式上。")
add("h","policy","23 个重载同一返回类型",
  "TS 6 给出的 23 个签名共享同一个 VNode 返回类型对象。一个非泛型重载已经能接受这些实参，无需继续展开 HTML 标签映射和其他候选。",
  "仍需证明至少有一条签名匹配。本实验没有把依赖回调上下文或返回类型有差异的重载合并。")
add("queuePostFlushCb","policy","函数的可选附加字段",
  "SchedulerJob 继承 Function，只增加了可选调度字段。零参函数满足函数基类，无需展开未传的调度标记。",
  "若实际暴露了同名字段，仍需核对字段类型。")
add("onErrorCaptured","policy","回调忽略了所有输入",
  "零参回调没有消费 Error 和组件实例，返回的 boolean 已经满足约束。原路径先实例化了默认错误类型。",
  "使用错误对象或实例的回调仍需相应类型。")
add("withKeys withModifiers","policy","回调约束展开过早",
  "传入的零参函数不读取 DOM 事件，交叉类型新增的缓存字段均可选。保留函数 T，单独验证修饰符列表。",
  "不能据此忽略声明了事件参数的回调。withModifiers 的无效修饰符仍须报错。")
add("provide","policy","先绑定可判定的条件",
  "先从第一个实参绑定 K。字符串键不满足带 symbol 的 InjectionKey，第二个实参就能按普通 T 推断，结果为 void。",
  "使用带类型的 InjectionKey 时，需要从键提取并约束值类型。")

add("createApp createSSRApp defineOptions","facts","只需检查已给出的选项",
  "当前参数只提供 name。TS 声明里存在一个无必填字段的对象分支，name 的非空类型是 string。检查它和索引约束即可。",
  "只覆盖可以证明的字段。setup、mixins 或其他依赖泛型的字段仍可能回退。")
add("defineExpose useCssVars","facts","有限记录对开放约束",
  "当 Record<string, …> 用作输入约束，实际记录的键是有限的。检查每一个已知值即可，不必先枚举全部字符串。",
  "把开放字典作为返回值时，需要另一套索引访问能力。")
add("callWithAsyncErrorHandling callWithErrorHandling handleError","facts","数字枚举与可空联合",
  "实例参数是 null，错误代码 0 属于声明中的枚举值。按字面量验证后复用固定返回值。",
  "不能把任意 number 当作合法枚举字面量。两个 callWith 函数的声明返回 any。")
add("onRenderTracked onRenderTriggered","facts","外层已绑定的回调",
  "函数类型别名的外层 T 在导出时已经绑定为事件回调。原 IR 只留下了自由变量 T。当前零参回调只需要其函数形态和 void 返回约束。",
  "若要读取事件的 target、key 等属性，仍要给出真正的事件类型。")
add("renderSlot","facts","空对象满足槽位索引",
  "传入空对象，没有槽位需要逐项验证，声明也没有必填槽位。单独检查槽名后复用 VNode。",
  "传入非空槽表必须检查每个槽函数和返回值。")
add("defineProps","facts","数组重载被无关候选挡住",
  "实参是字符串字面量数组。另一个可用候选要求的字符串索引不接受数组的数值 length。排除它后使用原有的有限映射。",
  "本例能保留只读的可选键，但字段类型来自声明中的 any。")

add("cloneVNode","origin","相同泛型应用的返回值",
  "输入和输出是同一 VNode<T, U>。上游已有闭合的 VNode 声明，匹配泛型头和默认参数后复用这个类型。",
  "复用的是类型。运行时克隆仍然是新对象。")
add("getTransitionRawChildren","origin","数组元素丢失声明来源",
  "上游元素是已知的 VNode。验证每个来源后可以复用闭合数组返回视图。",
  "这里只证明首层数组。读取元素的复杂子成员可能需要展开。")
add("isMemoSame","origin","已知 VNode 被重新展开",
  "上游值的声明和第一个形参完全一致。检查第二个数组后直接得到 boolean。",
  "该类型检查不保证实际的节点已经附有缓存数据。")
add("withDirectives","origin","约束可以由来源满足",
  "上游 VNode 已满足 T 的约束，第二个参数为空数组。返回原来的 T。",
  "非空指令元组需要检查各自的参数和修饰符。")
add("createHydrationRenderer","origin","完整渲染器选项已知",
  "TS 样本的返回类型就是形参的 RendererOptions<Node, Element>。可直接校验同一声明身份。",
  "所用的是已声明的输入。现场构造的渲染器选项还需要结构检查。")
add("patchProp","origin","导出时已替换宿主类型",
  "外层 HostElement 已绑定为 Element。实际来源也是 Element，其他参数能独立检查。",
  "不能凭一个对象有相似字段就认定它是 DOM 元素。")
add("render","origin","两个实参各命中一个分支",
  "节点和容器分别来自已知的 VNode 和 Element，两者都直接满足相应联合中的一支。",
  "仍需保留原声明的类型参数。")
add("setDevtoolsHook","origin","参数提取丢失原类型",
  "输入来自该函数的 Parameters 提取结果。相同的 DevtoolsHook 身份能避免再次展开接收者。",
  "这是专用 TS 测试入参，对实际工程的收益需要单独测量。")
add("setTransitionHooks","origin","节点和钩子的原类型相同",
  "两个参数均同原签名的声明类型一致。不需要再次计算节点或钩子的完整属性表。",
  "钩子使用了已声明类型的样本。")
add("resolveTransitionHooks","origin","来源丢失触发递归预算",
  "节点、过渡状态和实例均有上游依据，选项是无必填字段的空对象。过渡状态通过包含延迟子对象来源的投影行对照。",
  "原日志的预算耗尽是重复展开的结果。这里没有提高递归上限。")
add("Transition","origin","组件上下文实际已绑定",
  "空 props 满足可选字段约束，第二个实参来自原签名的 Parameters。恢复两个条件后复用闭合结果。",
  "该结果仍含 dynamic，且输入含专用 TS 样本。")
add("hydrate","origin","宿主交叉类型只增可选字段",
  "第一个实参保持 VNode<Node, Element> 身份。对共享 Element 分支的声明，预先核对额外可选字段的兼容性。",
  "普通 createTextVNode 的返回类型不能直接替代这个 DOM 专用 VNode。")
add("withMemo","origin","回调返回类型可证明兼容",
  "回调已返回 VNode。只对同一泛型声明的闭合类型检查返回值的可赋值性，其他参数分别验证。",
  "结果视图带有来自 VNode<any, any> 的动态成员。")

add("compile compileToFunction","blocked","渲染函数返回异构联合",
  "字符串模板已满足输入类型。返回的 RenderFunction 固定，但其结果混有标量、节点和数组，当前投影器无法表示。",
  "改联合分支求值能省查询，不能定义 Kotlin 如何消费 VNodeChild。")
add("createSlots","blocked","开放槽字典",
  "空的槽表和空的动态槽数组能通过检查。结果是按字符串索引的 SSRSlot，无法展开成固定字段。",
  "还要表达槽函数的非固定参数。")
add("useAttrs","blocked","命名字段与开放索引并存",
  "Attrs 既有字符串索引又有 class 和 style。当前投影器会整体拒绝，单独取这两个字段时它们的联合也未能投影。",
  "只处理索引不足以让两个命名字段都获得精确类型。")
add("useSlots","blocked","只读槽字典",
  "返回 Readonly<InternalSlots>，任意槽名映射到可能缺失的槽函数。",
  "需要保留只读性、可选值和槽调用签名。")
add("guardReactiveProps","blocked","索引遮住了可用字段",
  "输入记录满足开放数据约束，固定返回值包含 VNodeProps 与字符串索引的交叉类型，还可能为 null。整行无法投影。",
  "单独取 ref_for 和 ref_key 能得到 boolean 或 string 与 undefined 的联合，适合按键延迟投影。")
add("normalizeProps mergeProps toHandlers","blocked","开放字典返回值",
  "输入的有限字段可以检查，返回声明却只保证字符串索引。不能把输入的具体键直接当作输出键。",
  "需要保留索引的 any 或 unknown 语义，不能擅自恢复成精确字段。")
add("useCssModule","blocked","字符串索引没有有限键表",
  "返回固定的 Record<string, string>，单独取一个键能得到 string。当前无法生成带类型的任意键读取。",
  "可优先考虑 Kotlin 的索引读取，不应捏造 CSS 类名。")
add("hydrateOnIdle hydrateOnInteraction hydrateOnMediaQuery hydrateOnVisible","blocked","回调嵌套 DOM 类型",
  "固定返回 HydrationStrategy。投影嵌套回调时一路展开 Element，碰到带索引的 NamedNodeMap。",
  "延迟 Element 可以绕过首个阻塞点，外层还需表示清理函数或 void。")
add("normalizeStyle resolveComponent resolveDynamicComponent","blocked","异构联合没有单一视图",
  "输入检查能够完成。返回的不同分支可能是字符串、对象、函数或特殊符号，没有共同的安全 Kotlin 表示。",
  "考虑保留联合与类型收窄，不宜直接选最方便的分支。")
add("resolveDirective","blocked","指令联合与嵌套实例",
  "返回值可为对象指令、函数指令或 undefined。继续投影时还会碰到组件实例与 Record 的联合。",
  "预先报告失败不会自动产生可用的指令类型。")
add("withScopeId","blocked","返回另一个带可选参数的函数",
  "TypeQuery 引向 withCtx 的完整签名。该函数包含可选的组件实例等参数，当前函数投影没有这种表示。",
  "保留可选参数、调用方式及返回约束后才能安全使用。")

add("effect","remain","可调用对象丢失附加属性",
  "可以从 getter 得到 T，但 ReactiveEffectRunner<T> 同时有 (): T 和 effect 字段。默认 TS 路径只投影为函数。",
  "应保留调用签名、附加成员及原声明身份。只把它投成 () -> T 会继续破坏 stop。")
add("stop","remain","前一个值的类型已经丢失",
  "原 TS 签名接受 runner。输入经过 Kotlin 投影只剩一个函数，送回 TS 后因缺 effect 属性报 TS2345。",
  "TS 对照确认 stop(effect(...)) 合法，普通函数不合法。不能放宽为接收所有函数。")
add("createRenderer","remain","泛型实参要传到另一个类型",
  "从 RendererOptions<Node, Element> 推出 HostElement 后，必须构造 Renderer<Element> 并把参数带入 render 和 createApp。",
  "原型只证明同一声明和简单约束的复用，尚不能把不同泛型头的成员契约一起恢复。")
add("withDefaults","remain","反向推断映射类型",
  "需要从 DefineProps<T, BKeys> 的只读映射和交叉类型反推原始 T、布尔键，再处理默认值工厂和缺失值。",
  "样本最终是只读的 active: boolean。简单退回输入 T 会丢失只读性和默认值语义。")
add("defineComponent defineCustomElement defineSSRCustomElement","remain","多重载与构造签名",
  "选项、泛型默认值或重载选择仍有未决部分。TS 算出的根类型还包含构造签名，现有投影器无法表达。",
  "即使把参数检查全部本地化，仍需设计构造器及实例成员的表示。")
add("defineAsyncComponent","remain","输入和输出都有构造类型",
  "TS 原调用合法。生成 loader 样本时，Promise 里的组件构造类型已无法投影，外层调用的结果也带构造签名。",
  "上游 sample_loader 的请求不计入 Vue 请求数。不能只依据外层错误判断求值器。")
add("defineEmits","remain","事件字面量与可变参数",
  "数组分支可保留事件名 save，结果是带事件名字面量和 rest 参数的函数，当前不能直接投影。",
  "只生成一个无约束的可变参数函数会吞掉事件名错误。")
add("defineModel useModel","remain","Ref 与递归元组的交叉",
  "ModelRef 结合 Ref 的读写类型和带修饰符的递归元组。对整个结果求值时被元组及索引阻断。",
  "useModel 的 value 可以单独求出 string，写入数字会报错。当前无显式类型的 defineModel 示例只能得到 unknown。")
add("defineSlots useSSRContext","remain","泛型默认值仍是开放字典",
  "本次没有显式类型实参，默认参数最终以字符串作为开放键集合。原型没有将这种泛型默认实例等同于全局固定返回值。",
  "还需区分只读槽、可能缺失的上下文和调用点给出的具体类型。")
add("renderList","remain","重载回调与异构元素",
  "先按来源类型选重载和回调参数，结果数组的 VNodeChild 再包含多种互不相同的值。",
  "仅拿到数组外壳不足以检查元素访问。")
