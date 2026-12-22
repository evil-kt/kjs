# 复查 Vue 的 75 个回退调用

> 本文是 0.14.0-generics.1 的历史对照。正式求值器已经整合经过验证的规则并继续扩展。最新结果见[主入口报告](../README.md)。从新版工作区重跑本实验时，脚本会把归档 npm 包解到单独的临时工程，不覆盖正式版的测量。要测试新版请在仓库根目录运行 `npm run test:vue`。

[打开逐项清单](index.html) · [下载 CSV](audit.csv) · [上轮基线](../README.md)

**按原来的 75 个调用，至少 42 个能保留首层 Kotlin 类型，同时省去逐调用 TS 查询，占 56%。** 这 42 个里，17 个通过改变求值顺序或固定结果策略即可处理，12 个还需从声明中提取少量信息，13 个需要保留上游的类型身份。若把“与 ref 类似”严格限定为求值与预计算策略，答案是第一组 17 个。把投影过程中丢失信息也算进去，答案是 42 个。

所有改动都在基准目录和临时编译器副本中。正式的 kjs 0.14.0-generics.1、IDEA 插件、Vue 和 KVUE 均未更改。版本为 Vue 3.5.44、TypeScript 6.0.3、Kotlin 2.5.0。

## 先核对基线

本轮重新生成了与上轮逐字相同的 136 个 Kotlin 调用。每个 Vue 主入口函数取一组输入。普通参数、链式输入和带类型的 TS 样本都保留原样。原版插件在有声明快照、无 TS 服务时通过 61 个，失败的名字与联机 trace 中 75 个回退名字逐项相同。

原始 75 项包含 39 个回退后可得非动态视图、6 个含 `dynamic` 的视图、29 个根结果无法投影、1 个传回 TS 时实参信息丢失。只把每条签名的返回计算临时替换为已完成，保留参数、约束和重载检查后，有 15 个能通过，另有 60 个仍未完成输入侧检查。这个对照不会参与真实调用的返回类型选择。

## 42 个新增离线调用

| 先后启用的规则 | 新增 | 其中非动态 | 全部 136 个中离线通过 |
| --- | ---: | ---: | ---: |
| 原版默认快照 | — | — | 61 |
| 调整求值和固定返回策略 | 17 | 16 | 78 |
| 补充浅层声明信息与有限记录检查 | 12 | 9 | 90 |
| 恢复同一声明的身份和泛型应用 | 11 | 10 | 101 |
| 对共享声明的交叉类型和回调结果预验兼容性 | 2 | 1 | 103 |

表格按第一次足以通过的层次归类，同一个调用只计一次。每层都用真实 K2 重编。层次之间可以互相依赖，顺序改变时单层数字可能变化。最后把 103 个成功样本一起编成 KLIB，确认不存在推断套接字，也没有按需展开请求。103 个里 96 个首层结果不含 `dynamic`，7 个含动态类型。

### 一、求值策略与固定结果，17 个

- **5 个联合分支。** `createBaseVNode`、`createBlock`、`createElementBlock`、`createElementVNode` 和 `createVNode` 的标签参数都已命中 string。旧路径仍试图把特殊符号、组件、DOM 等分支完全展开。这些调用已有固定返回类型。
- **5 个可空结果。** `getCurrentInstance`、`getCurrentScope`、`getCurrentWatcher`、`useHost`、`useShadowRoot` 的返回值与实参无关。旧策略跳过所有联合。这里仅预计算去掉 null 或 undefined 后有一个确定主体的结果，保留缺失值来源。
- **2 个重载。** `h("div","hello")` 的 23 个签名在 TS 6 中共享同一返回类型对象。只要确实证明一个不需要泛型和上下文的重载可接受这两个参数，就能复用 VNode。`nextTick()` 按最少参数个数只剩一个零参重载。带回调的形式仍需推断。
- **5 个局部约束。** `provide` 可以先确定键类型再展开条件。`onErrorCaptured`、`withKeys`、`withModifiers` 的零参回调不读取事件或错误对象。`queuePostFlushCb` 所需的函数基类已经满足，附加调度字段都是可选的。

### 二、声明信息与有限检查，12 个

- `createApp`、`createSSRApp`、`defineOptions` 只提供字符串 name。可以先寻找一个无需额外必填字段的对象分支，验证已给字段及索引限制。
- `defineExpose` 和 `useCssVars` 是有限对象满足开放约束的问题。`renderSlot` 传入的是空槽表。`defineProps` 的字符串数组可排除不兼容的对象重载。这里要检查数组自带的数值 length 和字符串索引约束。
- `callWithAsyncErrorHandling`、`callWithErrorHandling`、`handleError` 的错误代码 0 是合法枚举成员，实例分支为 null。
- `onRenderTracked` 和 `onRenderTriggered` 的回调别名已在外层实例化。原 IR 却只保留了未绑定的 T。当前零参回调用已解析的函数形态和返回约束即可。

### 三、上游身份，13 个

- 同一声明、相同泛型头或已经证明的约束覆盖 `cloneVNode`、`getTransitionRawChildren`、`isMemoSame` 和 `withDirectives`。例如 `cloneVNode` 复用输入的 VNode 类型，运行时仍产生新对象。
- `createHydrationRenderer`、`patchProp`、`render`、`resolveTransitionHooks`、`setDevtoolsHook`、`setTransitionHooks` 和 `Transition` 使用明确声明的 TS 样本。声明身份没有理由在转成 Kotlin 视图后丢失。
- `hydrate` 和 `withMemo` 还需要额外的可赋值性检查。实验只对共享同一类型分支或泛型头的闭合声明预验关系。这里还没有证明任意对象满足 DOM 或回调约束。

### 这些数字能说明什么

42 项包括 29 个普通输入、5 个链式调用和 8 个专用 TS 样本。其中 3 个是 SFC 宏，1 个在浏览器入口没有同名导出。去掉专用输入、宏和浏览器缺少的导出后仍有 30 项，26 项首层不含动态类型。原来已有固定返回值的 25 个回退调用中，24 个恢复了首层视图，另一个是丢失 runner 信息的 `stop`。

42 项里有 19 项的首层含延迟成员。用 5 个真实的嵌套访问检查时，5 个根调用留在 JVM，后续访问触发 5 次子对象展开和 2 次成员查询。仅仅有首层类型，不保证整条访问链都离线。

另有 6 项原来的结果就包含 `any`。其中 `callWithAsyncErrorHandling`、`callWithErrorHandling`、`Transition` 根值为动态类型，`defineProps`、`getCurrentWatcher`、`withMemo` 含动态成员。实验没有在任何失败处人为补 `dynamic`。

## 另外 19 个可以直接报告同类错误

这 19 项与上述 42 项没有重合。在生成声明快照时，单一非泛型签名的固定结果就会被当前投影器拒绝。先证明调用参数有效，才能重用这条诊断。9 项原来的参数检查就能完成，10 项需要前面提到的额外规则。

| 阻塞 | 数量 | 例子 |
| --- | ---: | --- |
| 开放索引、槽函数或命名字段与索引并存 | 8 | `useAttrs`、`useSlots`、`useCssModule`、`mergeProps`、`guardReactiveProps` |
| 渲染函数返回异构联合 | 2 | `compile`、`compileToFunction` |
| 异构根类型或指令的嵌套联合 | 4 | `normalizeStyle`、`resolveComponent`、`resolveDirective`、`resolveDynamicComponent` |
| 嵌套回调展开 DOM，碰到 NamedNodeMap | 4 | 四个 `hydrateOn…` 函数 |
| 返回函数含可选参数 | 1 | `withScopeId` |

16 项报错文本相同。其余 3 项是 `compile`、`compileToFunction` 和 `resolveDirective`，联合成员顺序或类型缩写有差异。检查与默认策略相同的 19 个错误入参时，没有用预期的投影失败掩盖参数错误。

## 最后仍需要查询的 14 项

| 结果 | 数量 | 函数与下一处阻塞 |
| --- | ---: | --- |
| TS 能给出可用首层 | 3 | `createRenderer` 跨泛型应用传递宿主元素类型，`withDefaults` 反向推断映射和布尔键，`effect` 需要可调用对象及其成员 |
| 丢失原始身份 | 1 | `stop` 收到的 runner 只剩函数，缺少 effect 字段 |
| 泛型求解后仍有构造签名 | 4 | `defineComponent`、`defineCustomElement`、`defineSSRCustomElement`、`defineAsyncComponent`。最后一项的 loader 样本自身也无法完整投影 |
| 递归交叉类型 | 2 | `defineModel`、`useModel` 同时有 Ref 和元组语义 |
| 泛型默认实参是开放字典 | 2 | `defineSlots`、`useSSRContext` |
| 其余变长参数与异构集合 | 2 | `defineEmits` 返回带事件名字面量和 rest 参数的函数，`renderList` 返回异构 VNodeChild 数组 |

这些是当前实验规则的边界。尤其值得继续验证的两组如下。

1. `effect` 和 `stop` 共用一个根因。TS 6 接受 `stop(effect(() => "hello"))` 并拒绝只有调用签名的普通函数。原版往返后两者难以区分。保留 runner 的泛型应用、调用签名及附加成员，才能同时解决返回和消费。
2. `useModel`、`defineModel` 和 `guardReactiveProps` 有可以先保留的字段。独立检查 `useModel(...).value` 得到 string，写入数字报 TS2322。`defineModel("name").value` 只有 unknown。`guardReactiveProps` 的 ref_for 和 ref_key 可以单独检查。这些是 TS 成员级证据，没有计入 JVM 已经恢复的 42 项。

## 从首个报错看真正能省下多少

原版的关键位置如下。行号对应本次本地版本。

- [TypeOperations.kt](../../../compiler/fir/TypeOperations.kt) 第 139 行会先计算联合的全部成员，再合并结果。第 288 行要求能枚举映射后的字符串键。用开放映射构造返回对象和用它校验一份有限的输入是不同的问题。
- [TypeCalls.kt](../../../compiler/fir/TypeCalls.kt) 第 172、268 行先计算泛型约束和完整形参，第 275 行才有机会复用固定返回。这说明 25 个函数虽然有固定结果，仍然会发请求。安全的修正是缩小参数验证所需的信息，不能跳过检查。
- [type-ir.mjs](../../../tool/type-ir.mjs) 第 85 行只补回有限的外层类型参数，第 111 行会把缺少普通名字的成员与索引等一起标为不支持，第 265 行限制了预计算签名。
- [infer.mjs](../../../tool/infer.mjs) 第 87 行优先把可调用对象投影成函数，可能丢失附加属性。第 92、98 行会拒绝一些构造签名和带索引的对象，第 395 行过滤固定返回中的联合和数组。

首因来自原版联机 trace。原始报错只记录第一个未处理节点。下表中每行后三列之和等于该行总数。

| 旧求值器首先停在哪里 | 总数 | 新增离线通过 | 仅提前报错 | 仍需 TS |
| --- | ---: | ---: | ---: | ---: |
| 开放键集或非字符串键 | 25 | 10 | 10 | 5 |
| 计算属性或索引签名 | 18 | 12 | 2 | 4 |
| 声明合并 | 10 | 7 | 3 | 0 |
| 类型参数未绑定 | 7 | 4 | 3 | 0 |
| 缺少泛型推断依据 | 6 | 2 | 0 | 4 |
| 名义类型 | 3 | 3 | 0 | 0 |
| TypeQuery | 2 | 1 | 1 | 0 |
| 无法确定有限记录 | 2 | 1 | 0 | 1 |
| 达到推断预算 | 1 | 1 | 0 | 0 |
| 未知接收者 | 1 | 1 | 0 | 0 |
| **合计** | **75** | **42** | **19** | **14** |

## 查询量与代价

| 配置 | 访问 TS 的 Vue 函数名 | 实际 Vue 查询次数 | FIR 通过 |
| --- | ---: | ---: | ---: |
| 0.14.0-generics.1 原版 | 75 | 80 | 106 |
| 启用能够给出可用首层的规则 | 33 | 33 | 106 |
| 再预存已确定的投影失败 | 14 | 14 | 106 |

`onRenderTracked`、`onRenderTriggered`、`onErrorCaptured`、`withKeys`、`withModifiers` 原本都要先检查回调参数再检查结果，因此减少 42 个函数的回退，能省 47 次 Vue 查询。第二步再省 19 次。三轮失败的 30 个名字完全相同。另有 1 次属于 `sample_loader` 测试输入的上游查询，前两轮发生，最后一轮提前报错，三轮都未把它计入 Vue 的请求量。

完整声明快照包含 136 个 Vue 函数和测试输入声明。未压缩载荷从 577,713 字节增加到 647,818 字节，约增加 68.5 KiB 或 12.1%。在本机预热两次后，新建 7 个 TS Program 取中位数，基础声明准备约 283 毫秒，额外提取证据约 22 毫秒。基础耗时包含基准适配与契约，额外耗时只含声明分析。这些数值不能直接折算成编译或 IDE 响应的加速比。

**建议实现顺序。** 优先做联合短路、固定返回和无参重载，随后补有限对象、外层回调和枚举约束。保留声明身份时先覆盖真实 VNode 链路，再评估专用 TS 样本的收益。预存失败可以减少空转，但用户仍然看不到类型。若目标是减少无法使用的 API，优先验证带索引的对象、可调用对象和 ModelRef 的命名成员。

## 如何核验

- [声明信息](facts.mjs)只读 TS 声明，先于 Kotlin 参数分析生成。没有按函数名填入调用答案。[实验求值器](Audit.kt)仅在原求值器返回 Unsupported 后尝试正向证明。原本已经判错或通过的调用不会被覆写。实验层不具备完整 TS 重载解析的一般性。
- [隔离编译](harness.mjs)只改写测试临时目录中的源码，使用真实 K2、默认预处理方式和不存在的套接字。联机对照要求内存中生成的快照与离线快照的摘要一致。[首层比较](Compare.kt)忽略临时编号，保留结构、可选性、读写类型、方法参数个数、null 与 undefined 的来源。它不证明所有延迟成员都等价。
- [TS 6 对照](oracle.mjs)独立验证原来 136 个调用和 73 个错误输入。反例没有一个被放行。20 个由原 JVM 求值器直接诊断，1 个由 K2 拦截，52 个交给 TS。另有 33 组读取与不兼容赋值均在本地验证。[延迟展开测试](late.mjs)验证 5 个深层访问。
- [附加输入](variants.mjs)使用原清单中属于这 75 个名字的 30 组参数变体和 2 个链式诊断。2 个原本就能离线通过，9 个新增通过，11 个能提前诊断，10 个仍需查询。它们不加入主样本分母。
- [运行时验证](runtime.mjs)把 [Smoke.kt](Smoke.kt) 通过实验副本离线编译并链接为 JS，使用真实 Vue 3.5.44 运行 9 个 API。检查了 VNode、克隆身份、应用版本、事件修饰符、Promise 和响应式作用域。作用域外原值为 undefined，Kotlin 安全调用得到 null。未对全部宏或 DOM 操作做运行验证。

## 复现

在仓库根目录使用已安装的依赖和 Kotlin 工具链缓存，确保允许本机私有 Unix 套接字。耗时主要来自多轮独立 K2 编译。运行下列命令可从原始声明重新生成基线及本报告。

```sh
npm run build:cli
node benchmarks/vue-types/fallback/run.mjs --refresh
```

省略 `--refresh` 会复用已有基线，缺失时会重新生成。只重新生成清单可运行 `node benchmarks/vue-types/fallback/report.mjs`。原版中间数据位于 `.kjs/vue-study/`，实验数据位于 `.kjs/vue-75/`。关键文件包括 `observed.json`、`live.json`、`controls.json`、`proof/trace.tsv`、`proof/out/vueAudit.klib` 和 `cost.json`。测量默认保留本地路径，生成的清单不含绝对路径。
