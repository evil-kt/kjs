# Vue 主入口的本地类型求值

[打开逐项清单](vue.html) · [逐项 CSV](vue.csv) · [上轮 75 个回退的隔离实验](fallback/README.md) · [运行 Kotlin 示例](../../examples/type-system/README.md)

**正式求值器在 TS 生成声明快照后，可断开服务编译 125/136 个代表调用，占 91.9%。** 其中 107 个首层结果不含 `dynamic`，18 个含有动态类型。另有 6 个在本地报告无法投影，5 个需要查询 TS。联机时 127 个通过 FIR 及合并 KLIB 构建。

使用 kjs 0.33.0-coroutines.1、Vue 3.5.44、TypeScript 6.0.3 和 Kotlin 2.5.0。按 `import * as V from "vue"` 主入口的导出名字统计。未计入编译器和服务端渲染器等独立入口。与上一轮使用同一份 136 个 Kotlin 调用。Vue 和 KVUE 的实现均未修改。

## 共享 jsinfer 与 Promise 投影

冻结的 0.16.0-klib.1 基线与 0.17、0.18 的 136 个代表调用逐项一致。0.33 的[协程投影](../../docs/coroutines.md)有三处预期变化。`nextTick()` 从预计算的方法集合变为 JVM 直接求值的 `Promise<void>`。`defineComponent` 和 `defineAsyncComponent` 的 TS 对照视图为 `serverPrefetch` 保留了 Promise 层。其余 133 项逐项一致。离线集合、诊断和远端查询次数均未变。

[对照脚本](migration.mjs)比较[冻结的基线](baseline-0.16.json)与新结果，覆盖 FIR 求值路径、结果种类、回退原因、错误、JVM 与 Checker 返回视图和离线集合。`npm run test:vue` 校验这三项的每个变化字段，对其他差异直接报错。正例合并成 KLIB 后再检查归档中没有投影类。独立验证还包括 73 个错误输入、33 组字段读取与错误赋值、按需展开和真实 Vue 运行。

## 各版本对照

| 指标 | 0.14 正式版 | 0.14 实验副本 | 0.15 正式版 | 0.16 基线 | 0.17 / 0.18 / 0.33 共享类型 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 断开服务后编成 KLIB | 61 | 103 | 125 | 125 | 125 |
| 其中首层不含动态类型 | 60 | 96 | 107 | 107 | 107 |
| 本地确定投影失败 | 0 | 19 | 6 | 6 | 6 |
| 查询 TS 的函数名 | 75 | 14 | 5 | 5 | 5 |
| 实际 Vue 查询次数 | 80 | 14 | 5 | 5 | 5 |
| 开启 TS 后通过 FIR 并合并编译 | 106 | 106 | 127 | 127 | 127 |

原有的 61 个和实验找回的 42 个全部保留。在实验的 103 个之上，额外增加了 22 个可离线编译的代表调用。原来 75 个回退中，64 个改为离线通过，其中 47 个不含动态类型。6 个在本地报错，另外 5 个仍查询 TS。新增可用的首层视图包括原来失败的 21 个名字，其中两个组件函数仍需 TS。

## 125 个离线调用的构成

| 实际路径 | 数量 | 说明 |
| --- | ---: | --- |
| JVM 直接求值 | 43 | 包括 `nextTick()`、`ref`、`computed`、`watch`、`effect`、`useModel`、`withDefaults` 和 `createRenderer` |
| 先校验实参，再复用闭合声明结果 | 64 | 包括 `h`、`createApp`、`createVNode`、`stop` 和 `useCssModule` |
| JVM 或预计算通过，结果含动态类型 | 18 | 包含 TS 自身的 any、部分回调参数或索引值为动态的结果。在清单中单列 |

- **函数也能有属性。** `effect` 返回的 runner 可直接调用，可以读取 `runner.effect` 并传给 `stop`。重建 TS 类型时保留来源。普通函数不能冒充 runner。`watch` 的句柄保留 `pause`、`resume` 和 `stop`。
- **开放索引和具名字段共存。** `useCssModule()["book"]` 可以得到字符串。`guardReactiveProps` 的 `ref_for`、`ref_key` 可单独读取。只读索引不能写，字面量键仍要遵守对应属性的限制。`noUncheckedIndexedAccess` 控制未知字符串键的读取是否带 undefined。
- **交叉类型保留可用的部分。** `useModel` 从已知字段恢复读写类型。未指定类型的 `defineModel("name")` 使用 unknown。这里保留了 ModelRef 的具名属性及 TS 来源，尚未在 Kotlin 里提供元组解构。
- **事件与槽位。** `defineEmits(arrayOf("save", "paste"))` 限制事件名并保留尾部参数。`useSlots()["default"]` 可能缺失。槽函数和清理回调的参数、返回值可以分层展开。SFC 宏仅做静态检查。
- **声明身份。** `createRenderer` 从输入类型恢复宿主类型，首次调用复杂方法时可把类型实参带回 TS。实验验证了 `render(null, element)` 正确，传布尔值报错。只传一个外形相似的普通对象不能获得同样的声明身份。

125 个离线调用中，34 个带有显式待展开成员或子对象。另有些方法本身需要 TS 继续检查。5 个深层访问的对照中，根调用都无需查询，继续访问字段时发生 5 次子对象展开和 2 次成员查询。切换到 `typescript.fallback = "error"` 后，同一批 125 个调用也全部通过。此时真正需要服务的深层访问会报告原因。

## 余下的 11 个

| 本轮结果 | 函数 | 限制 |
| --- | --- | --- |
| 本地报告投影失败 | `compile`、`compileToFunction`、`normalizeStyle`、`resolveComponent`、`resolveDirective`、`resolveDynamicComponent` | 声明的固定结果涉及异构联合。只有实参检查通过后才复用诊断 |
| TS 回退成功 | `defineComponent`、`defineAsyncComponent` | 重载和泛型仍由 TS 选择。保留组件的静态成员及原声明，可继续传给其他 API。视图中含动态成员，不提供 Kotlin 构造语法 |
| TS 回退后仍无法投影 | `defineCustomElement`、`defineSSRCustomElement`、`renderList` | 前两个主要是纯构造签名。最后一个返回异构 VNodeChild 数组 |

## 204 个类型表达式

独立测量零参数探针的返回表达式，禁用固定返回值捷径。每个名字使用一组有效类型实参。保留 npm 公开名称时，可以为尚未展开的字段保存类型来源。额外的仅导入类型实验使用完全相同的 204 个表达式。

| 首层投影路径 | 仅导入类型 | 保留公开类型名 | 其中仅纯类型 |
| --- | ---: | ---: | ---: |
| JVM 直接得到非动态视图 | 28 | 28 | 28 |
| JVM 得到部分非动态视图 | 0 | 13 | 13 |
| JVM 视图含动态成员 | 3 | 5 | 5 |
| JVM 不支持，TS 能投影成非动态视图 | 56 | 43 | 40 |
| JVM 不支持，TS 结果含动态成员 | 19 | 17 | 16 |
| 两条路径均无法投影根类型 | 98 | 98 | 95 |
| **总计** | **204** | **204** | **197** |

28 个直接结果中有 5 个空接口。额外 13 个部分结果包括 `ComputedRef`、`ModelRef` 和 `ReactiveEffectRunner`。这些是调用返回位置的可表示性实验，不能据此直接在 Kotlin 源码里 import 所有 TS 类型名。`InputTypeHTMLAttribute` 在 JVM 得到 String，TS 路径的投影器仍会拒绝该表达式。`MethodOptions`、`CustomRefFactory` 和 `ToRefs` 的直接或延迟表示差异在清单中可对照。[虚拟键名对照](keys.mjs) 单独测量原始键名的影响，没有计入支持率。

## 统计口径与复现

- 主入口有 361 个 TS 名字。197 个纯类型、136 个可调用值、28 个其他值。其中 7 个值也可作为类型使用。共 188 条函数签名。浏览器 ESM 入口实测 171 个值，含 10 个无同名 TS 声明的值。`compileToFunction`、`createBaseVNode`、`ReactiveFlags` 仅有 TS 值声明。仅统计浏览器中的 134 个可调用值时，124 个可离线通过。
- 136 个代表调用由 115 个普通输入、10 个链式输入和 11 个需要已声明 TS 入参的样本构成。另测 107 个参数变体和 2 个链式对照。每个名字只占一票，未覆盖所有重载的全部组合。真实工程分布见[类型系统说明](../../docs/type-system.md#真实示例的调用分布)。
- [回归入口](verify.mjs) 检查原来的 42 个实验通过项仍在正式离线集合中。73 个错误调用全部被拒绝，22 个由 JVM 直接判错，1 个由 K2 拦截，50 个交给 TS。33 组类型读取与错误赋值已做独立对照。10 个实际 API 通过 [Smoke.kt](fallback/Smoke.kt) 编译链接并在 Vue 中运行。其余调用仅统计编译期行为。
- 全量导入仍会将部分纯类型重导出误生成为动态值。清单标出了这些名字，不计入函数统计。

在仓库根目录安装依赖并准备工具链缓存，需要允许本机私有 Unix 套接字。

```sh
npm run bench:vue
npm run test:vue
```

第一条测量并生成清单。第二条也会执行测量，随后校验联机与离线对照、反例、成员展开和运行时。源码和中间结果位于 `.kjs/vue-study/` 及 `.kjs/vue-official/`。使用 [run.mjs](run.mjs) 读取实际声明，[Probe.kt](Probe.kt) 调用正式 JVM 求值器，[fir.mjs](fir.mjs) 使用真实 K2 并验证 KLIB，[report.mjs](report.mjs) 核对 trace、TS 对照和编译结果。
