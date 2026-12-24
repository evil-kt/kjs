# kjs 技术路线与设计取舍

当前原型 `0.26.0-transparent.1`。任务状态、优先级与依赖统一维护在 [TODO.md](TODO.md)。本文记录设计方向和仍需决定的语义，实验边界见[互操作排查记录](docs/interop-findings.md)。

**让 Kotlin 能自然地调用 JavaScript，也让 JavaScript 能直接使用 Kotlin 生成的值。** 前端统一类型检查，运行时优先消除对象和集合的额外转换。两条线可以并行推进。KVUE 和 ElTable 只用于评估。

## 已定的方向

- **项目命名。** CLI 命令和仓库名均为 `kjs`，代码托管在 [evil-kt/kjs](https://github.com/evil-kt/kjs)。
- **JS 互操作优先。** 尽量让 JS 直接识别数组、对象、属性和函数，允许与 JVM 有明确的语义差异。涉及键相等性、对象身份、可变性和缺失值时，先定义可观察行为。
- **改动范围仅限 kjs。** KVUE 保持 Kotlin Multiplatform，长期兼容 Maven / KMP 和 npm / kjs 两条消费路径。评估使用现有 KVUE 产物，不要求修改其源码、组件声明、导入器、KSP、插件或打包方式。
- **用等价的 JS 操作判定运行时差异。** 对照相同的数据表示、访问入口和操作。只在 JS 能做到、Kotlin 写法却被迫转换或生成代码失效时追查 kjs。编译器不按 `jso`、`ElTable` 或 `ref` 的名字分支。
- **本轮范围。** 优先语言互操作和直接影响日常开发的 IDEA、增量编译、工作区体验。暂缓库制包与发布体系、Maven/npm 双发流程、调试、测试框架集成及上线工作。

## 目前能用到哪里

| 方向 | 已有能力 | 尚未打通 |
| --- | --- | --- |
| 工程与工具链 | [kotlin.json](examples/environments/kotlin.json) 单环境或数组、平台组合、插件筛选、KLIB 依赖及 friends。已锁定 Kotlin 2.4.21、2.5.0 和 TS 6 | 跨模块同形接口的赋值兼容和热替换仍需细化 |
| npm 与 KVUE | [KVUE 本地包](packages/kvue/package.json) 声明 KLIB、处理器、插件和 DOM 需求。[书架](examples/kvue-vite/kotlin.json) 通过 Kotlin import 引用本地 JS/TS 和 Vue | 默认导出、纯类型导入、跨语言自动导入仍待补齐 |
| 类型投影 | [本地求值和回退](docs/type-system.md)已覆盖有限映射、重载与回调、异形记录公共字段、可选字段、访问器及按需成员。IDEA 会按期望类型提示嵌套键 | `jsinfer` 是标记接口。KVUE 原函数仍返回 `dynamic`，需由适配函数提供契约。跨模块和反向声明见下一节 |
| Vite 和 IDEA | 具名虚拟模块、`vite.config.kt` 引导、[直接导入 `.kt`](docs/kt-imports.md)、[跨文件热更新](docs/abi-invalidation.md)、[源码增删移动与类成员失效](docs/source-tree.md)、常驻 FIR/IR、IDEA 分环境导入和分析 | 跨语言导航、跨进程复用、跨 KLIB 失效范围待做 |

## 语言和运行时

### 统一的 TypeScript 前端

[类型系统任务](TODO.md#1-typescript-类型系统)已形成一个可运行的实现。`jsinfer`、`@JsSignature` 和已配置的 JS/TS 模块共用一套前端。详细决策、样例和实测数据见[类型系统说明](docs/type-system.md)。

1. **Node 侧预处理声明。** TS 6 解析模块、别名、重载和声明引用，生成版本化的类型表达式与可预计算的闭合结果。
2. **JVM 本地求值。** 对有限键集、索引和映射类型、常见泛型、条件类型和回调进行局部计算。先绑定可以确定的类型参数，保留可读、可写和只读的区别。四个示例共 81 个去重请求，72 个由 JVM 计算，另有 9 个复用固定结果。这个比例只描述当前样例。
3. **在 FIR 中保留精度。** `TsType` 是 kjs 的不可变类型树，`TsView` 在共享 `jsinfer` 上保留类型表引用。K2 使用接收者作用域、结构兼容性与可空合并扩展。IR 在写入 KLIB 前处理临时成员访问，公开类型通过注解和索引传递。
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
| RT-01 [共享运行时](docs/shared-stdlib.md) | 独立编译的 npm 库通过 `output.stdlib` 共享标准库 | Node、Vite 运行，跨包类型检查与体积对照 |
| RT-02 [Tree Shaking](docs/shared-stdlib.md#tree-shaking) | 将类与自身初始化绑定，保留完整 ESM 导出 | 单个共享模块、三组 Vite 产物大小、元数据与伴生对象回归 |
| RT-03a [KVUE 书架](benchmarks/kvue-stdlib.md) | 共享运行时复用常驻 FIR 与 IR，开发时提供稳定的模块入口 | 生产包体积、单文件修改、浏览器回执和未保存草稿 |

后续仍要区分同形接口的结构兼容和 Kotlin 的名义类型身份，完善开发服务依赖替换时的失效与诊断。依赖外部声明的递归引用、重载、品牌与按需成员见 KL-05。更多声明位置与运行时参数适配见 KL-07。

### 优先消除对象和数组的 JS 互操作回退

先用普通 JS 消费者验证，再用现有 ElTable 评估。目标是减少手写字段名注解、逐行 `jso` 转换、容器复制和 `asDynamic()`。以下是 kjs 侧希望直接交给 JS 的输入形式。

```kotlin
data class Row(val name: String, var count: Int)
val rows = arrayListOf(Row("Ada", 1), Row("Bob", 2))
```

1. **对象字段。** 对 kjs 本地编译的简单类，建议默认让公开实例属性获得与源码一致的 JS 名称，显式 `@JsName` 优先。先评估等价的属性级命名策略，核对读取、写入、枚举、序列化、冲突和覆盖关系。不对输入的第三方 KLIB 改名。
2. **模块导出。** 确实需要 JS 直接 import 的声明使用 `@JsExport`。可选的自动导出策略只覆盖符合条件的公共声明。遇到重载冲突、不可导出类型或已有显式策略时应说明原因，不把整个工程无条件改为 `@file:JsExport`。
3. **集合。** 保留元素类型和行引用。比较 JS 原生数组表示与已有 `asJsArrayView()`，解决 `JsArray<T>`、`Array<T>` 和 Kotlin 集合在调用边界的适配。单靠导出类名无法解决外层数组问题。
4. **同路径对照。** JS 和 Kotlin 同时绕开代理时，Vue 不通知是共同表现。只有等价 JS 操作触发而 Kotlin 未触发时，才追查属性改名、绕过访问器、隐式复制或代理丢失。详见[对照结果](docs/interop-findings.md#同路径响应式对照)。

**ElTable 仅作为观察点。** 观察普通对象字段能否用 `row.name` 读到、数组能否按 JS 方式使用、编辑能否在同一路径写回。已有 `jsinfer` 和泛型作用域实验证明行类型可以传递。若某个现有绑定已擦除类型，应单独记录为静态契约限制，不据此要求 KVUE 改动或新增表格专用规则。

### JS 对象、集合和 Kotlin 语言语义

优先解决表格暴露出来的对象与数组问题，再依次推进 Map、Set 和迭代器。以下是建议，尚未成为默认行为。

| 需要定下来的规则 | 建议起点 |
| --- | --- |
| 普通 class | 尽可能生成标准 ES class，保留公开属性名称、getter/setter 和原型。分别规定属性访问、枚举和序列化行为 |
| data class 与 `@JsObject` | 对纯数据记录探索原生对象表示。显式选择结构语义的类型才允许外部对象按形状赋值。先决定构造校验、`is`、`copy` 和相等性，再讨论默认开启范围 |
| List 与 ArrayList | 先区分只读视图、可写视图和明确复制。需要定义越界、长度变化、元素写入和迭代行为，以及进入现有 KMP API 时如何适配 |
| Map 与 Set | JS 原生模式允许对象键按引用身份区分。明确缺失键、保存 `undefined`、`null`、删除和返回旧值的语义。普通 JS 数据对象和 Map 独立建模 |
| 后续运行时议题 | 在稳定对象和集合边界后，再评估 `Iterable` 与 `Symbol.iterator`、`KClass` 与 JS 构造器、`Promise` 与 `suspend`、`Long` 与 `BigInt` 的转换。保留取消、溢出及反射的差异说明 |
| 平台与兼容性 | browser、node、bun 决定宿主 API。集合与对象语义单独决策，避免换宿主就改变同一段代码的相等性或调用约定 |

### 双向类型推断与透明导入

- **输入与输出双向推断。** 已能从外层函数的记录参数取得内联对象的期望键，检查缺少的必填项、拼错的键和错误值。重复键按类型联合处理。后续可扩展到更复杂的泛型上下文。
- **类型精度。** Kotlin `Int` 和 JS `number` 已区分。`any`、`unknown`、`never`、`null`、`undefined` 各有投影视图。推断来源和访问器的独立写入类型仍须通过跨模块契约继续保留。
- **按需展开成员。** 已验证 `ref → computed → watch`、递归对象与大对象。判别联合依赖 `Extract` 和判空才能收窄，后续按使用频率评估自动分支分析。
- **[透明 import](docs/transparent-imports.md)。** 已支持本地 JS/TS、npm 具名导出、scope、子路径、别名及 `node:`，保留原有显式映射。后续扩展默认导出、纯类型引用、复杂重导出、类和构造器。
- **反向导出。** 对公开函数的投影返回值生成可供 TS 消费的稳定结构声明。允许用户显式保留 `dynamic`。TS 直接 import Kotlin 源文件时，先找到所属环境，再映射到对应导出，避免重复编译和创建模块实例。

## 贯穿各阶段的开发体验

| 优先顺序 | 直接影响编辑和构建的工作 |
| --- | --- |
| [IDEA](TODO.md#6-idea-开发体验) | 补全与诊断跟随类型能力同步落地。自动导入、参数提示、JSDoc、导航和重构共用模块与符号来源 |
| [Vite](TODO.md#7-vite-与热更新) | [无状态类的成员级更新](docs/member-hmr.md)已验证。继续细化共享实例、KSP 组件增删、复杂重新导出与共享 TS 模块的失效范围 |
| [编译服务](TODO.md#8-编译服务与增量编译) | 按环境和版本复用索引、编译进程与只读依赖。区分 TS 实现、签名、Kotlin ABI、inline/常量、KSP 输入和平台配置变化。编辑缓冲区独立 |
| [工程配置](TODO.md#9-工程配置与依赖) | CLI、Vite、IDEA 使用同一解析结果。说明平台、工具链和插件从哪里来，为什么启用或跳过 |
| [多工程](TODO.md#10-工作区与本地协作) | 保留 npm workspace 提升与嵌套解析，逐步支持 pnpm、Bun 工作区、根目录导入多个工程及本地 KMP 产物变动通知 |

## 接下来要定的设计边界

1. 真实项目中还有哪些高频 TS 回退值得本地实现？先收集按声明去重的数据和诊断差异，再决定是否增加规则。
2. 跨包同形接口如何复用？在 IDEA 和常驻编译器中，依赖变动时如何只失效受影响的规则和符号？
3. 哪些本地属性默认保留 JS 名称，哪些声明需要自动导出？优先覆盖普通 class 和 data class 的公开实例属性，单独处理模块导出。
4. 当 JS 调用需要数组、Kotlin 手里是集合时，哪些情况可以无复制地使用已有视图，哪些需要真正的原生集合表示？以对象身份、读写、迭代和可观察效果为准。
