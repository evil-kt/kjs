# kjs 技术路线与设计取舍

[evil-kt 公共核心的设计边界](docs/evil-kt-core.md)记录 kjs、kgo 与 KSharp 的长期分工。[跨模块互操作、标准库与运行时](docs/interop-round.md)已有验收记录。继续以 IntelliJ IDEA 的原生跨语言体验为目标。先在 kjs 内用实际用例验证来源、引用、版本与重构边界，公共库提取另行决策。

当前源码为 `0.0.4` 候选版。任务状态、[六档优先级](TODO.md#优先级)与依赖统一维护在 TODO。[首个 Preview 的三组工作](TODO.md#首个-preview-的三组工作)已完成，本轮 4 项 P0、18 项 P1 的结果见[候选构件验收](docs/preview.md)。本文记录设计方向和仍需决定的语义，实验边界见[互操作排查记录](docs/interop-findings.md)。

**让 Kotlin 能自然地调用 JavaScript，也让 JavaScript 能直接使用 Kotlin 生成的值。** 前端统一类型检查，运行时优先消除对象和集合的额外转换。两条线可以并行推进。KVUE 和 ElTable 只用于评估。

## 已定的方向

- **Preview 优先保证功能正确。** 标准库保留完整的公开导出，最终 Tree Shaking 交给应用的 JS 打包器。[书架实测](benchmarks/kvue-esm/README.md)作为体积基线。演示阶段稳定后再研究如何利用 Kotlin 编译器改进标准库的 ESM 输出，见 [RT-05](TODO.md#4-集合与运行时)。
- **项目命名。** CLI 命令和仓库名均为 `kjs`，代码托管在 [evil-kt/kjs](https://github.com/evil-kt/kjs)。
- **JS 互操作优先。** 尽量让 JS 直接识别数组、对象、属性和函数，允许与 JVM 有明确的语义差异。涉及键相等性、对象身份、可变性和缺失值时，先定义可观察行为。
- **改动范围仅限 kjs。** KVUE 保持 Kotlin Multiplatform，长期兼容 Maven / KMP 和 npm / kjs 两条消费路径。评估使用现有 KVUE 产物，不要求修改其源码、组件声明、导入器、KSP、插件或打包方式。
- **用等价的 JS 操作判定运行时差异。** 对照相同的数据表示、访问入口和操作。只在 JS 能做到、Kotlin 写法却被迫转换或生成代码失效时追查 kjs。编译器不按 `jso`、`ElTable` 或 `ref` 的名字分支。
- **本轮范围。** 优先解决工程与构建正确性、TypeScript 与 IDEA 日常开发体验，用[发布包](docs/npm-release.md)完成真实消费端验收。正式版准备和未来路线见[暂缓范围](TODO.md#暂缓范围)。

## 目前能用到哪里

| 方向 | 已有能力 | 尚未打通 |
| --- | --- | --- |
| 工程与工具链 | [kotlin.json](examples/environments/kotlin.json) 单环境或数组、平台组合、插件筛选、KLIB 依赖及 friends。已锁定 Kotlin 2.4.21、2.5.0 和 TS 6 | 跨模块同形接口的赋值兼容和热替换仍需细化 |
| npm 与 KVUE | [KVUE 本地包](packages/kvue/package.json) 声明 KLIB、处理器、插件和 DOM 需求。[书架](examples/kvue-vite/kotlin.json) 通过 Kotlin import 引用本地 JS/TS 和 Vue | 见[命名类型](docs/named-types.md)。编辑器全局符号搜索和自动插入导入仍待补齐 |
| [插件提供的调用能力](docs/binding-plugins.md) | [混编示例](examples/vue-bindings) 通过 npm 插件识别 `BookCard.vue` 的默认导出。KotlinBinding 和 TsView 在变量、泛型和 KLIB 间传递调用签名，IR 转为 KVUE 节点 | 已覆盖插件重载、泛型 Props 和事件、Slots、模型、实例引用及别名。复杂宏和模板检查仍由 Vue 工具负责 |
| 类型投影 | [本地求值和回退](docs/type-system.md)已覆盖有限映射、重载与回调、异形记录公共字段、可选字段、访问器及按需成员。IDEA 会按期望类型提示嵌套键，CLI 与 IDEA 的[结构诊断](docs/type-system.md#投影错误如何定位)显示字段和路径 | `jsinfer` 是标记接口。KVUE 原函数仍返回 `dynamic`，需由适配函数提供契约。跨模块和反向声明见下一节 |
| IDEA | 分环境导入、TS 投影和补全。[未保存的 Kotlin 导出](docs/live-typescript.md)可直接更新 TS 补全和诊断。[跨语言引用示例](examples/idea-references)支持双向跳转、查找用法、重命名 Kotlin 属性和整体撤销 | 更多导出形式、复杂继承、跨环境及跨包来源、编辑冲突处理 |
| Vite | 具名虚拟模块、`vite.config.kt` 引导、[直接导入 `.kt`](docs/kt-imports.md)、[跨文件热更新](docs/abi-invalidation.md)、[源码增删移动与类成员失效](docs/source-tree.md)、常驻 FIR/IR | 跨进程复用、跨 KLIB 失效范围待做 |
| [协程与 Promise](docs/coroutines.md) | 挂起导出、显式等待、按调用点选择异步回调。可选 npm 包提供任务作用域、取消和异步迭代 | 独立链接图之间不保证共享调度器。传统 ES5 状态机的挂起 Lambda 导出仍受上游限制 |
| TS 推断服务 | 常驻工作线程按内容复用[文件快照](benchmarks/ts-snapshots/README.md)，声明替换失败时保留上一版编译结果 | 多个独立调用的合并请求、跨工程共享依赖 |

## 语言和运行时

### 统一的 TypeScript 前端

[类型系统任务](TODO.md#1-typescript-类型系统)已形成一个可运行的实现。`jsinfer`、`@JsSignature` 和已配置的 JS/TS 模块共用一套前端。详细决策、样例和实测数据见[类型系统说明](docs/type-system.md)。

1. **Node 侧预处理声明。** TS 6 解析模块、别名、重载和声明引用，生成版本化的类型表达式与可预计算的闭合结果。
2. **JVM 本地求值。** 对有限键集、索引和映射类型、常见泛型、条件类型和回调进行局部计算。先绑定可以确定的类型参数，保留可读、可写和只读的区别。四个示例共 81 个去重请求，72 个由 JVM 计算，另有 9 个复用固定结果。这个比例只描述当前样例。
3. **在 FIR 中保留精度。** `TsType` 是 kjs 的不可变类型树，独立编译器在共享 `jsinfer` 上使用 `TsView` 保存类型表引用。原版 IDEA 通过 FIR 自有符号、伴生对象和会话内作用域参与推断。K2 使用接收者作用域、结构兼容性与可空合并扩展。IR 在写入 KLIB 前处理临时成员访问，公开类型通过注解和索引传递。
4. **只对不确定项选择回退。** `typescript.fallback` 默认为 `typescript`，也可选 `dynamic`、`error`。若已确定返回结构，先给出简单泛型视图，保留复杂成员的声明来源。重载或约束无法判定时才提交整个调用。明确错误、服务故障和取消分开处理。[Vue 实测](benchmarks/vue-types/README.md)记录了关闭服务后的实际编译结果。

当前选择保留普通 Kotlin 接口和注解。暂无添加语言关键字或按 npm 包区分回退策略的需要。后续性能工作以[服务与增量任务](TODO.md#8-编译服务与增量编译)为准。

### 跨模块的类型契约

[反射实验](experiments/reflection/README.md) 已验证编译器可以把 Kotlin 类型树、注解、默认参数信息和可执行分发器写到 KLIB。同一 KLIB 在另一个未加载该插件的编译进程中可以通过 `Book::class.reflected()` 使用这些成员。另有[与正式求值器的组合测试](experiments/reflection/combined.mjs)覆盖 Vue 代理、原对象和停止订阅。

反射描述服务于运行时，TS 投影契约还要表达调用点的求值规则。可以共享版本、模块和声明身份设计。反射实验保持单独启用，后续需评估多库共用运行时、模块入口命名、元数据裁剪和哪些成员应当阻止 DCE。

**[跨包投影已接入正式构建](docs/klib-projections.md)。** [独立进程实验](docs/interop-findings.md#跨进程声明实验)验证了声明传递的可行性。Kotlin 可仅靠 KLIB 和包清单使用两个上游。TS 和 Node 通过同一份包的 `exports` 读取声明与 JS。

| 任务 | 当前实现 | 验证 |
| --- | --- | --- |
| KL-01 标记声明的归属 | `JsSignature` 与 `jsinfer` 统一放进按 Kotlin 版本和标记源码摘要缓存的 KLIB | 两个包一起参与链接时只有一个标记模块 |
| KL-02 类型契约 | KLIB 原生元数据保留 Kotlin 声明，内嵌的版本化索引关联模块、符号、具体投影、泛型规则、引用和摘要 | 可选、只读、嵌套 `Int`、`Readonly<T>` 和 `T[K]` 在另一个进程恢复 |
| KL-03 下游使用 | FIR 还原 `@JsView`，JVM 用已导出的规则求解新调用 | [两个 npm 包](examples/klib/README.md) 联合编译、断开服务后的单轮编译、第三个工程消费再导出、真实 IDEA 补全与检查 |
| KL-06 [TS 导出](docs/typescript-exports.md) | `TsType` 恢复具体签名，保留泛型声明，桥接可变参数 | TS 6 独立消费端精确推导、错误诊断和 JS 运行 |
| RT-01 [共享运行时](docs/shared-stdlib.md) | 独立编译的 npm 库统一从 `@evil-kt/stdlib` 导入标准库 | Node、Vite 运行，跨包类型检查与体积对照 |
| RT-02 [Tree Shaking](docs/shared-stdlib.md#tree-shaking) | 将类与自身初始化绑定，保留完整 ESM 导出 | 单个共享模块、三组 Vite 产物大小、元数据与伴生对象回归 |
| RT-03a [KVUE 书架](benchmarks/kvue-stdlib.md) | 共享运行时复用常驻 FIR 与 IR，开发时提供稳定的模块入口 | 生产包体积、单文件修改、浏览器回执和未保存草稿 |

[后续验收](docs/interop-round.md)已覆盖 KLIB 同形记录复用、引用过期、命名类型的递归和品牌、ESM 与 CommonJS 属性及方法导出。增量服务仍按依赖类型表做保守失效，更细的符号级失效见 INC-01 和 INC-02。

### 优先消除对象和数组的 JS 互操作回退

[BookStore](examples/native-store) 已验证普通 JS 和 TS 消费者可以直接接收 Kotlin 行对象及原生列表。[实测](benchmarks/native-interop/README.md)也对照了实际 Element Plus 表格。

```kotlin
data class Row(val name: String, var count: Int)
val rows = arrayListOf(Row("Ada", 1), Row("Bob", 2))
```

1. **对象字段。** 对 kjs 本地编译的普通类和 data class，公开实例属性默认获得与源码一致的 JS 名称，显式 `@JsName` 优先。已经验证读取、写入、枚举、序列化、冲突和覆盖关系。输入的第三方 KLIB 保留原名。
2. **模块导出。** kjs [默认导出](docs/typescript-exports.md#默认导出与主动隐藏)本模块中的公开源码声明。`@JsIgnore` 隐藏声明，`@file:dev.kjs.JsIgnore` 为整份文件保留显式导出策略。依赖 KLIB 的自动导出限于原模块。
3. **集合。** [kjs 标准库](docs/native-interop.md)在 Kotlin 2.5.0 和 ES2015+ 使用 Array 子类实现 `actual ArrayList`。`asJsArrayView()` 返回同一对象，原地清空保持已传出的引用有效。传给 TS API 时，[区分定长数组和可变长度数组](docs/native-interop.md#静态数组类型)，保留元素引用并检查外部写入能力。
4. **同路径对照。** JS 和 Kotlin 同时绕开代理时，Vue 不通知是共同表现。只有等价 JS 操作触发而 Kotlin 未触发时，才追查属性改名、绕过访问器、隐式复制或代理丢失。详见[对照结果](docs/interop-findings.md#同路径响应式对照)。

**ElTable 仅作为观察点。** 观察普通对象字段能否用 `row.name` 读到、数组能否按 JS 方式使用、编辑能否在同一路径写回。已有 `jsinfer` 和泛型作用域实验证明行类型可以传递。若某个现有绑定已擦除类型，应单独记录为静态契约限制，不据此要求 KVUE 改动或新增表格专用规则。

### JS 对象、集合和 Kotlin 语言语义

优先维护 Kotlin 逻辑语义和真实 JS 对象身份。基础对象、ArrayList 和[原生 Map 与 Set](docs/native-interop.md#原生-map-与-set)已实现。[同步迭代与集合](docs/interop-round.md#同步迭代与-kmp-集合)已补齐 JS 拉取协议、惰性 Sequence 和显式关闭。

| 需要定下来的规则 | 建议起点 |
| --- | --- |
| 普通 class | 尽可能生成标准 ES class，保留公开属性名称、getter/setter 和原型。分别规定属性访问、枚举和序列化行为 |
| data class 与 `@JsObject` | 对纯数据记录探索原生对象表示。显式选择结构语义的类型才允许外部对象按形状赋值。先决定构造校验、`is`、`copy` 和相等性，再讨论默认开启范围 |
| List 与 ArrayList | 普通工厂直接创建原生数组子类，保留越界和 Kotlin 结构相等语义。任意 List 接口实现没有原生数组保证，传统 KLIB 见[兼容范围](docs/native-interop.md#兼容范围) |
| Map 与 Set | [书架索引](examples/native-collections)的 Kotlin 和 JS 操作共享存储。Kotlin 按结构补查对象键，JS 使用 SameValueZero。原生存储合并正负零。普通对象、字典和 Map 独立建模 |
| 基础值 | [转换评估](docs/interop-round.md#基础值的转换决策)记录 Pair、Regex、Throwable、KClass、Long 的 JS 入口和语义差异，保留显式转换 |
| 平台与兼容性 | browser、node、bun 决定宿主 API。集合与对象语义单独决策，避免换宿主就改变同一段代码的相等性或调用约定 |

### 协程与 Promise

[协程工作清单](TODO.md#11-协程与-javascript-异步互操作)已在[异步书架](examples/async-books)和[可选运行时](packages/coroutines)中验证。复用 Kotlin/JS 编译器的挂起导出，保留 Kotlin 源码和 KLIB 的调用语义。

- **分别表示挂起和异步结果。** `suspend fun load(): Book` 和 `fun load(): Promise<Book>` 在 JS 侧都可以返回 `Promise<Book>`。前者在 Kotlin 侧需要挂起上下文，后者可以先保存 Promise，再显式 `await()`。`suspend` 属于可调用签名，Promise 属于 `TsType`。JS 导出按实际解包行为生成声明，保留泛型和集合的内部类型。
- **明确无返回值的约定。** `suspend fun save(): Unit` 对 TS 暴露 `Promise<void>`。成功时由协程直接 `resolve(undefined)`，省掉一次 Promise 回调，Kotlin 内部保留 `Unit`。挂起回调通过[链接阶段的调用适配](docs/coroutines.md#js-传入挂起回调)区分 JS 和 Kotlin，`Continuation` 只进入 Kotlin 调用。
- **按调用点选择回调。** TS 的 `() => void` 允许忽略返回值。JS 宿主是否等待 Promise、是否捕获拒绝是独立问题。同步代码保留原来的返回和抛错方式，挂起代码将 Promise 交给宿主。FIR 在参数类型确定后检查实际挂起点，覆盖直接引用、已定型的挂起函数和尾随 Lambda。
- **运行时按需引入。** 普通挂起导出和基础等待使用标准库。结构化并发、生命周期与取消由可选运行时和宿主协作。Promise 自身不携带 Job，取消等待不保证底层请求已中止。本地插件通过 [KotlinBinding](docs/binding-plugins.md#回调作用域) 接管事件处理与释放，KVUE 只作对照。

### 双向类型推断与透明导入

- **输入与输出双向推断。** 已能从外层函数的记录参数取得内联对象的期望键，检查缺少的必填项、拼错的键和错误值。重复键按类型联合处理。后续可扩展到更复杂的泛型上下文。
- **类型精度。** Kotlin `Int` 和 JS `number` 已区分。`any`、`unknown`、`never`、`null`、`undefined` 各有投影视图。推断来源和访问器的独立写入类型仍须通过跨模块契约继续保留。
- **按需展开成员。** 已验证 `ref → computed → watch`、递归对象与大对象。判别联合依赖 `Extract` 和判空才能收窄，后续按使用频率评估自动分支分析。
- **[透明 import](docs/transparent-imports.md)。** 本地 JS/TS、npm、scope、子路径、别名及 `node:` 保留原有显式映射。透明导入支持纯类型、默认导出、重导出、命名空间、类和泛型构造器，Vite 别名会与 TS 路径核对。
- **反向导出。** 对顶层属性、函数、类成员和结构重载生成 TS 声明。允许用户显式保留 `dynamic`。TS 直接 import Kotlin 源文件时，先找到所属环境，再映射到对应导出，避免重复编译和创建模块实例。

## 贯穿各阶段的开发体验

| 方向 | 直接影响编辑和构建的工作 |
| --- | --- |
| [IDEA](TODO.md#6-idea-开发体验) | 补全与诊断跟随类型能力同步落地。自动导入、参数提示、JSDoc、导航和重构共用模块与符号来源 |
| [Vite](TODO.md#7-vite-与热更新) | [无状态类的成员级更新](docs/member-hmr.md)已验证。继续细化共享实例、KSP 组件增删、复杂重新导出与共享 TS 模块的失效范围 |
| [编译服务](TODO.md#8-编译服务与增量编译) | 按环境和版本复用索引、编译进程与只读依赖。区分 TS 实现、签名、Kotlin ABI、inline/常量、KSP 输入和平台配置变化。编辑缓冲区独立 |
| [工程配置](TODO.md#9-工程配置与依赖) | CLI、Vite、IDEA 使用同一解析结果。说明平台、工具链和插件从哪里来，为什么启用或跳过 |
| [多工程](TODO.md#10-工作区与本地协作) | 保留 npm workspace 提升与嵌套解析，逐步支持 pnpm、Bun 工作区、根目录导入多个工程及本地 KMP 产物变动通知 |

## 接下来要定的设计边界

1. 真实项目中还有哪些高频 TS 回退值得本地实现？先收集按声明去重的数据和诊断差异，再决定是否增加规则。
2. 跨包同形记录已可复用。在 IDEA 和常驻编译器中，依赖变动时如何只失效受影响的规则和符号？
3. 公开范围已统一。如何继续缩小复杂继承、泛型和嵌套类型在 IDEA 实时声明与完整链接结果之间的差异？
4. 演示阶段稳定后，如何利用 Kotlin 编译器改进标准库 ESM 的生成方式，便于外部打包器裁剪并保留跨包 ABI 和动态访问语义？
