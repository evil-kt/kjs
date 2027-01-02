# kjs 技术路线与设计取舍

**让 Kotlin 直接参与 JavaScript 工程。** 应用用 npm 生态管理依赖，Kotlin、JS、TS 和 Vue 共享真实对象。开发者在 IntelliJ IDEA 中应能沿声明导航、检查、重构和撤销。CLI 和[仓库](https://github.com/evil-kt/kjs)继续使用 `kjs`。

## 当前决策

### JVM 与 JavaScript 双栈

**从现在起，能用 Common Kotlin 实现的 kjs 逻辑优先使用 Common Kotlin。** 目标是让同一份语言规则既能服务 JVM 上的 IDEA 和编译器，也能编译到 JavaScript 或 Wasm，供 Node.js、独立语言服务和 VS Code 使用。这是工具链自身的运行环境选择，与 [KVUE 的 KMP 和 kjs 双栈](#kmp-双栈与工作区)分开演进。

例如，判断 `Book.title` 能否随原声明改名时，公共代码根据符号来源、命名策略和文档版本生成编辑计划。IDEA 负责从 PSI 和 K2 提取信息、执行写入和撤销。未来的语言服务器可以把同一份计划转换为 LSP 的 `WorkspaceEdit`。

当前构建继续复用官方 Kotlin/JS 编译器，IDEA 保留原生 K2 和 PSI。逐步把可复用的规则与宿主代码分开，优先利用 KMR 已有的公共能力。语言服务可以先于构建工具脱离 JVM。现阶段无需同时交付两个运行目标，[独立后端](#何时需要独立后端)仍按 P100 评估。

### KVUE 互操作

**同一份 Gradle 生产的 JS KLIB 已在两套独立工程通过验收。** KMP 保留 Kotlin 包装。kjs 0.0.6 在链接时消除 KVUE 0.0.3 标记的单引用包装，对有额外行为的 `EffectScope` 和 `ComponentRef` 保留 Kotlin 实现。

| 阶段 | 要回答的问题 | 验收依据 |
| --- | --- | --- |
| 0.0.6 发布前 | Kotlin 声明为 `Int` 的函数还会静默返回 `undefined` 吗？ | [两个 P0](TODO.md#发布前先修复两个类型错误) 的正确写法读到 `1`，多读一层 `.value` 在源码位置报错 |
| ① 原生类型表示 | Kotlin 的名义类型、TS 视图和 JS 对象怎样保持一致？ | [类型与链接](TODO.md#原生类型表示)覆盖委托、泛型、KLIB、`.d.mts`、IDEA 与增量重建 |
| ② KVUE 响应式 API | 哪些类可以消除包装，哪些仍需要 Kotlin 实现？ | [按 API 验证](TODO.md#kvue-响应式-api)读写权限、身份、回调、清理和 KMP 对照 |
| ③ 真实组件 | 行类型能否贯穿表格、作用域插槽与事件，写回能否更新正确的 DOM？ | [真实调用](TODO.md#javascript-实际互操作)和[双栈交付](TODO.md#kvue-双栈)使用同一份组件与一组原生 JS 对照 |

0.0.5 与注解 0.0.1 是已发布组合。0.0.6 起 [CLI 与注解同版](docs/maven-release.md)。[kjs 候选构件验证](https://github.com/evil-kt/kjs/actions/runs/52104216069)与 [KVUE 双栈验证](https://github.com/IceCream-QAQ/KVUE/actions/runs/52108075296)均已通过。正式发布及公开仓库安装另行验收。任务状态见 [TODO](TODO.md#从哪里开始)。

## 原生类型表示

### 两个已经复现的错误

以下是修复前的记录。[当前回归](integration/native-signatures.test.mjs)使用无上游源码的 KLIB，并对照 TS 6 与 Vue 运行结果。

在 TypeScript 6、Kotlin/JS 2.5.0、Vue 3.5.44 和上述本地构件下，用 KVUE 的 `ref`、`reactive` 和 `shallowReactive` 编译以下 Kotlin。变量和函数保持普通 Kotlin 类型，不需要 `dynamic`。

```kotlin
import com.IceCreamQAQ.KVUE.*
import com.IceCreamQAQ.KVUE.reactive.RefValue

class State(val count: RefValue<Int>)
fun create() = ref(1)
fun nested() = ref(create())

fun innerType(): RefValue<Int> = nested().value
fun doubleRead(): Int = nested().value.value
fun direct(): Int = State(create()).count.value
fun deep(): Int = reactive(State(create())).count.value
fun shallow(): Int = shallowReactive(State(create())).count.value
fun listItem(): Int = reactive(arrayOf(create()))[0].value
```

| 调用 | 修复前的 kjs 实测 | 修复后的 Kotlin 行为 |
| --- | --- | --- |
| `nested()` | Vue 复用传入的 Ref，Kotlin 却推断出两层 `RefValue` | `nested().value` 为 `Int`。拒绝 `innerType` 的错误返回类型和 `doubleRead` 多余的 `.value` |
| `deep()` | 代理读取 `count` 时已解包。继续读 `.value` 得到 `undefined` | `reactive(State(create())).count` 为 `Int`。拒绝原来的 `deep` 函数体 |
| `direct()`、`shallow()`、`listItem()` | 都得到 `1` | 三处均保留 Ref 和 `.value`，原始 `State` 的声明不变 |

修复后，`innerType`、`doubleRead` 和 `deep` 要在 Kotlin 源码中被拒绝。移除这三个函数后，下面的正例应能编译并执行。

```kotlin
fun verifyRefValues() {
    val a = create()
    val s = State(a)
    check(ref(a) === a)
    val once: Int = nested().value
    val unwrapped: Int = reactive(s).count
    check(once == 1 && unwrapped == 1)
    check(s.count === a && shallowReactive(s).count === a)
    check(direct() == 1 && shallow() == 1 && listItem() == 1)
}
```

修复前的 `.d.mts` 把 `create()` 写成 `any /* RefValue<number> */`，把 `doubleRead()` 和 `deep()` 写成返回 `number` 的函数。后两者都能通过编译，执行时却返回 `undefined`。因此要同时检查 Kotlin 诊断、TS 消费者和 JS 执行结果。禁止靠删除所有 `.value`、自动加箱或放宽成 `any` 掩盖差异。

### 一个值的三种信息

| 信息 | 当前能力 | 下一步 |
| --- | --- | --- |
| Kotlin 声明与调用 | `RefValue<T>` 仍有 Kotlin 泛型、成员、扩展和委托操作 | 在 FIR 保留声明来源和 `KotlinBinding`。具体表达式通过 `TsView` 获得成员、读写类型与可用操作 |
| TypeScript 类型 | `TsType` 能表达外部具名类型和泛型。[`@JsSignature`](packages/annotations/README.md) 可显式引用外部函数声明，类级 `@JsType` 关联具名原生引用 | 让库按声明选择原生类型和函数签名。使用实际 npm 声明、重载和泛型实参计算视图，供 CLI、IDEA、KLIB 和 `.d.mts` 共用 |
| JavaScript 表示 | [`@KjsInline`](compiler/backend/InlineValues.kt) 在应用链接时读取 KLIB 的 IR，先消除符合条件的包装和转发调用，再执行 Kotlin/JS 的常规转换 | 核验求值次数、对象身份、运行时检查和重建行为。KMP 继续执行原构造和方法，原 KLIB 保持不变 |

**0.0.6 的契约入口。** 库作者用 `@JsType("vue", "Ref", "value")` 声明外部模块、类型名与载荷字段，用 `@JsSignature("typeof import('vue').ref")` 关联已安装的函数声明。普通内联签名仍限于 `dynamic` 和 `jsinfer`。`@KjsInline` 只负责表示转换，库作者需要保证声明和原生实现相符。具名原生输入的身份首次由 TS 检查，此后可以复用结果。

- **由调用决定视图。** `ref(existingRef)`、`ref(plainObject)`、`reactive(object)` 和 `shallowReactive(object)` 可产生不同结果。沿用 TS 6 声明和 JVM 本地求值，按需展开或回退。读取与写入分别检查，保留 Kotlin 的 `val`、只读约束和委托能力。原值与深代理不能互相污染类型。
- **由声明决定来源。** 关联 Kotlin 符号、外部模块、`TsSymbol`、类型实参和契约版本。同形的 `{ value: T }` 不自动获得 Vue 身份。框架适配器提供 Vue 规则，kjs 核心按符号处理。先实现 [KS-01、KS-02](TODO.md#ksymbol-与跨语言语义) 中本轮必需的关联。
- **由链接决定表示。** 仅对显式标注、可验证的单引用包装执行转换。检查非空 external 存储、构造转发和方法体。`boxedInit = true` 只适用于包装对象专用的初始化，例如 `ReadRef` 的 `markRaw(this)`。不等价的重写和额外状态要诊断。原生值没有被消除类的运行时身份，直接针对该类的 `is`、显式转换和类引用不受支持。混合基类仍要对有包装的实例做虚分派。

## KVUE 响应式 API

[任务与退出条件](TODO.md#kvue-响应式-api) · [注解边界](packages/annotations/README.md#用-kjsinline-消除单引用包装)

| API | kjs 的实现 | 双栈验收边界 |
| --- | --- | --- |
| `RefValue`、`ReadonlyRef`、`computed` | 直接传递原生引用，保留 Kotlin 委托和只读视图 | 两端均拒绝只读写入。检查缓存、可写 setter 调用次数和 `ReadRef` 混合分派 |
| `reactive`、`readonly` 及浅层版本 | 按返回位置投影 Vue 的类型，区分普通对象字段、数组元素、集合和浅代理 | 解包、只读、写回及代理身份按实际访问路径验证。用原值绕过代理时，取同路径 JS 作为基准 |
| `toRef`、`toRefs` | `nativeRef`、`nativeRefs` 和 `nativeReadonlyRefs` 让对象保留字段名和各自的读写类型 | 写回原字段并拒绝错键。已有 `toRefs` 继续返回 `Map<String, RefValue<Any?>>` |
| `watch`、`WatchHandle` | JS 直接收到 Vue 可调用的监听句柄。Kotlin 保留重载和 `WatchContext` | 两端对照暂停、恢复、停止、旧值、首次回调和清理次数 |
| `EffectScope` | 保留 Kotlin 包装，`run` 把原生 `undefined` 转为 `null` | 嵌套作用域、异常身份、暂停恢复和清理顺序均已对照 |

`ComponentRef` 需要记录上一实例并适配挂载与卸载。`PropertyValue` 和 `EventValue` 依赖组件上下文、默认值或事件绑定。保留这些 Kotlin 实现。不能由 `ReadRef<T>` 的静态类型推断所有子类都对应原生 Vue Ref。

## JavaScript 实际互操作

[工作清单](TODO.md#javascript-实际互操作) · [KVUE jso 示例](examples/kvue-jso/README.md) · [ElTable 实测](benchmarks/native-interop/README.md) · [组件绑定](docs/binding-plugins.md)

### 从真实调用出发

1. **对象构造。** 已标注的 `jso` 通过 KLIB 中的 `@JsSignature` 恢复嵌套读写检查，KMP 沿用 `dynamic`。[原生引用示例](https://github.com/IceCream-QAQ/KVUE/blob/e43bed8cb02e78e683ab3cf0c5e16ea3b703eb0c/kjs/demo/app/src/NativeRows.kt)对照原值、深浅代理、数组与 Map。旧包仍可使用 [Jso.kt](examples/kvue-jso/src/Jso.kt) 转发。
2. **表格与插槽。** [三种 ElTable 行](https://github.com/IceCream-QAQ/KVUE/pull/19)通过同一个 `RecordTable.vue` 适配器验证。`rowKey`、列名、单元格和选择事件关联到各自的行类型。比较 DOM 和通知时使用相同的 Vue 操作。原始宽签名仍需显式适配才能提供这些约束。
3. **双向调用。** 用 TS 库读写 Kotlin 对象，再从 Kotlin 调用 JS 回调。分别验证属性缺失、显式 `undefined`、`null`、默认参数、同步返回、抛错和 Promise 拒绝。核对实参数量、接收者、错误、IDEA、CLI 和 `.d.mts`。

### 互操作的验收边界

| 观察点 | 正例 | 必须保留的反例 |
| --- | --- | --- |
| 类型与值 | `book.info.page` 保留数字类型，表格插槽只提示该表的字段 | `row.email`、只读写入和内层表格误用外层行字段要报错。无法证明的动态键不能伪造精确类型 |
| 行对象与容器 | JS 修改同一行的公开可写字段，Kotlin 从原引用读回 | 元素相同不代表容器相同。复制出的数组可以用于快照，不能承诺 JS 的 `push`、替换或清空会写回原列表 |
| 原值与代理 | 比较 Vue 单元格文本、回调和通知次数，覆盖追加、替换、清空和重新赋值 | 同样绕过代理时，两种语言都不触发更新属于对照结果。不得用强制刷新掩盖差异 |

Kotlin 程序在两条构建路径中应保留业务语义。kjs 已有的原生集合、公开属性、`TsType`、`KotlinBinding` 和挂起桥接可以直接用。若仅有类型信息丢失，先补调用契约。若对象在边界已经被复制，修复表示或明确快照语义。对有实际收益的局部 FIR、IR、标准库调整使用同一组调用复验。

## KMP 双栈与工作区

[KVUE 工作清单](TODO.md#kvue-双栈) · [通用 KMP 验证](TODO.md#kmp-双栈与工作区) · [跨包契约](docs/klib-projections.md)

### 推荐的 KVUE 双栈方案

**KVUE 继续由 KMP 工程维护。每个运行库模块生产一份 JS KLIB，两个渠道共用构件。** Gradle 负责上游构建，kjs 应用直接安装 npm 包。用两个独立工程检查依赖、链接、类型和运行时行为。版本号相同仍需比对实际文件。

| 责任 | Gradle / Maven | kjs / npm |
| --- | --- | --- |
| 上游制包 | KVUE 的 `packKjs` 先生成本地 Maven 仓库，保留 Gradle 插件和编译器变体 | 同一任务调用 KVUE 的 `kjs/pack.mjs`，归档 `klib/`、`compiler/`、`ksp/`、`shared/` 和 `plugins/`，写入 `distribution.json` 和 `kjs.integrity` |
| 应用依赖 | Gradle 解析 JS 变体和传递依赖，按消费端选择 KSP、编译器插件 | kjs 发现 KLIB、处理器和插件，链接匹配的 `@evil-kt/stdlib`。Vue 由应用提供。继续核验版本冲突与单例 |
| 语言语义 | 使用普通 Kotlin 声明、KSP 与原有 IDE 支持，`ReadRef` 的初始化保持原样 | kjs 从 KLIB 读取契约，npm 适配器提供组件投影和编辑支持。KSP 和编译器插件负责构建，链接器处理标记的包装类 |

[KVUE 双栈入口](https://github.com/IceCream-QAQ/KVUE/tree/e43bed8cb02e78e683ab3cf0c5e16ea3b703eb0c/kjs)包含两套消费工程、制包和联验脚本。kjs 已支持[直接引用本地 KMP 产物](https://github.com/evil-kt/kjs/pull/124)。[两个 IDEA 插件共存时](https://github.com/IceCream-QAQ/KVUE/pull/20)按模块选择声明提供者。本仓的[旧制包模板](packages/kvue/pack.mjs)和[独立编辑器适配器](examples/kvue-editor)保留作旧版对照。

[KVUE 的正式发布流程](https://github.com/IceCream-QAQ/KVUE/blob/e43bed8cb02e78e683ab3cf0c5e16ea3b703eb0c/kjs/RELEASE.md)从同一次构建取出 Maven 文件和 npm 归档。正式标签的 Central 作业通过后，npm 工作流才能复用已验证的归档。重试时若版本已存在，只有摘要相同才跳过上传。

### 已做的双端对照

**KVUE 0.0.3 与 kjs 0.0.6 本地构件。** Gradle 用 Kotlin 2.3.21 生产 JS KLIB，两个独立应用用 Kotlin 2.5.0 消费，KMP 与 kjs 的 KSP 分别为 2.3.12 和 2.3.15。

- `RowPicker<T>` 的 KSP 输出相同，运行库、KVUI、KSP、代码生成、编译器插件和诊断模块共六个构件的摘要对应一致。两个应用通过 jsdom 挂载、事件、插槽和卸载检查。kjs 另通过 Chrome 生产构建、Vue 与 Kotlin 热更新。[KVUE PR #12](https://github.com/IceCream-QAQ/KVUE/pull/12) 补齐了 KMP 生产包的浏览器对照。
- `RefProbe.kt` 在 KMP 下保留 `RefValue` 和 `markRaw`，在 kjs 下 `handle === handle.asVueRef()`，Vue 原生 `isRef(handle)` 为真。泛型传递、局部和成员委托、可写计算属性、浅引用通知及原生监听写回通过。此处验证的是对象与调用行为，前文的[两个类型错误](#两个已经复现的错误)已纳入 kjs 的回归测试。
- [不依赖 Vue 的测试](integration/inline-values.test.mjs)移除上游源码后，比较两个链接器的对象身份、初始化次数、求值次数、委托和混合继承。应用函数体修改能复用常驻编译器。[替换上游转发方法](integration/inline-invalidation.test.mjs)按环境摘要保守重建，已验证失败与恢复。

#### 历史对照 · BookBadge

以 KVUE 0.0.2、Vue 3.5.44 和同一份 `BookBadge` 源码做了临时实验。传统消费端使用 Kotlin Multiplatform / Kotlin 2.5.0、KSP 2.3.12、KVUE Gradle 插件 0.0.2。kjs 消费端使用 npm 的 kjs 0.0.4、Kotlin 2.5.0、KSP 2.3.15 和书架随附的 KVUE 包。两端分别编译、链接，在 Node.js 23.11.0 中运行。Gradle 9.7.1 使用 JDK 21 和本地 Maven 依赖缓存，kjs 使用自己管理的工具链。

两端的核心调用相同。`BookBadge` 通过 `@VueComponent`、`@Prop` 和 `@Emit` 声明，`RenderGroup` 的扩展由 KSP 生成。以下摘录展示调用方式。

```kotlin
val book = jso("title" to "KVUE", "info" to jso("page" to 7))
var received = 0
val props = RenderGroup().BookBadge(
    title = book.title,
    onSaved = { received = it }
).buildVNode().asDynamic().props
check(props.title == "KVUE")
props.onSaved(book.info.page)
check(received == 7)
```

- **构件。** 对照 Gradle 实际解析的文件，两个运行库 KLIB、KVUE 编译器插件和共享诊断 JAR 与 npm 归档中的对应文件 SHA-256 一致。两个运行库的 KLIB 清单均记录 `compiler_version=2.3.21`。必须分别记录库的生产版本、应用编译版本和插件所需版本。
- **组件。** 声明必填 `title: String` 和事件 `saved: (Int) -> Unit`。两端均输出 `BOOK KVUE 7`，KSP 生成的 `BookBadgeKVueGenerated.kt` 逐字节相同。漏传 `title` 或把回调形参写成 `String`，两端都在相同源码行列拒绝。
- **数据。** 在两端的应用源码里分别定义 `data class Row(val title: String, val pages: Int)` 和 `val rows = arrayListOf(row)`。将引用交给 JS，得到下表。这里测的是应用自行生成的值，不能据此断言所有第三方 KLIB 内部创建的值都有相同表示。

| JS 直接观察 | 传统 Kotlin/JS 消费端 | kjs 消费端 |
| --- | --- | --- |
| `Array.isArray(rows)` | false | true |
| `rows[0] === row` | false | true |
| `row.title === "KVUE"` | false | true |
| `arrayOf(jso(...))` 可用数组下标和属性名读取 | 是 | 是 |
| 显式给行属性标注 `@JsName("title")`，对列表调用 `toTypedArray()` | 能读字段，保留行引用 | 能读字段，保留行引用 |
| 向该数组 `push` 一行 | 数组长度 2，原列表长度 1 | 数组长度 2，原列表长度 1 |

早期 `BookBadge` 对照仅检查 VNode 属性和调用。上表说明两个应用生成的行对象、容器可能不同。公共组件仍要区分快照和原地写回，kjs 对已经满足要求的值保留原引用。

### 何时需要分开构建

先把失败定位到类型契约、KSP 生成、编译器插件、KLIB ABI、标准库链接或 JS 数据边界。类型和编辑体验差异优先在适配器中处理。插件不兼容时单独选匹配的 JAR。仅当 KLIB 自身依赖特定基类、已内联实现或运行时符号，且现有链接方式无法保证行为时，再为该模块评估两份 KLIB。禁止静默替换或同时加载冲突变体。

[通用兼容实验](integration/stdlib-abi.test.mjs)保留以下扩展矩阵，排在真实 KVUE 两端消费之后。行内两个消费者使用同一摘要的归档。分别记录解析、链接、运行和 IDE 结果。

| 生产者 | 传统 Kotlin/JS 消费 | kjs 消费 |
| --- | --- | --- |
| 上游 Kotlin/JS 编译出的 KLIB | 原工具链对照 | 核对标准库替换、inline、继承及成员引用 |
| kjs 编译出的 KLIB | 验证是否依赖 kjs 专有声明、ABI 或插件 | 验证索引、共享运行时、JS 与 TS 消费 |

[同一份 KLIB 的双向验收](docs/kmp-compatibility.md)已覆盖 Kotlin 2.5.0 的六种组合。原版 KMP 和关闭插件的 kjs 产物可以直接交叉消费。默认 kjs 产物需要在传统 Kotlin/JS 端补齐 `dev.kjs.runtime`。KMP-02 继续验证插件生成的公共契约与身份，REL-01 再决定发布变体。

## 目前能用到哪里

本轮新增能力和限制见[双端对照](#已做的双端对照)与[类型反例](#两个已经复现的错误)。下表保留 0.0.4 时验证过的基础能力。

| 早期已验证能力 | 已知边界 |
| --- | --- |
| [原版 Kotlin 编译器](docs/stock-compiler.md)与[独立 IDEA 插件](idea/README.md)共用 FIR 视图，构建不再覆盖 Kotlin 类。项目由 `package.json` 和 [kotlin.json](examples/environments/kotlin.json) 描述 | 仍依赖版本相关的编译器 API。Kotlin 2.5.0 支持常驻 FIR、IR，2.4.21 使用独立编译重建。IDEA 验收范围为 2026.3（263 系列） |
| [TS 6 透明导入](docs/transparent-imports.md)、[类型投影](docs/type-system.md)、[具名类型与类](docs/named-types.md)、[KLIB 契约](docs/klib-projections.md)和[反向声明](docs/typescript-exports.md) | 类型能恢复不代表原始源码可定位。复杂重载、条件类型及回调仍可能需要 TS 求值 |
| [原生集合与对象](docs/native-interop.md)、[跨包共享运行时](docs/shared-stdlib.md)、[协程与 Promise](docs/coroutines.md) | 普通类有 Kotlin 身份，任意 `List` 没有原生数组保证。独立链接图之间也不保证共享协程调度器 |
| [IDEA 跨语言引用](examples/idea-references)、[未保存的 Kotlin 导出](docs/live-typescript.md)、[插件提供的组件语义](docs/stock-idea.md) | 已能从同一环境的 Kotlin、JS、TS、Vue 静态引用重命名 Kotlin 导出属性。复杂派生名称、跨环境写入和动态键仍有边界 |
| [Vite 直接导入 .kt](docs/kt-imports.md)、[跨文件失效](docs/abi-invalidation.md)、[源码树变化](docs/source-tree.md)和[无状态成员更新](docs/member-hmr.md) | 新符号、共享实例、未知 KSP 依赖和复杂循环引用可能扩大重建范围 |

仓外书架通过官方 npm 安装 kjs 0.0.4，从 GitHub Release 安装插件。KVUE 0.0.2 使用示例随附的 npm 归档和编辑器适配器。直接打开目录后，11 个 Kotlin 文件通过检查，6 个组件获得编辑器声明。生产构建、错误浮层跳转与撤销恢复均可用。交付链路见[发布说明](docs/npm-release.md)。

### 已定的方向

- **保留 Kotlin 逻辑语义。** `Int` 保持 32 位有符号语义。泛型约束、求值顺序、返回值、相等性和异常有可观察的契约。允许底层表示、算法和原型不同，差异要能被调用方理解和验证。
- **对象身份从创建处确定。** 经过 `Any`、泛型、TS `any` 或联合类型时保持引用。Vue 响应式只比较原值和代理访问路径都相同的操作。以等价 JS 能触发而 Kotlin 未触发的情况作为回归。见[同路径对照](docs/interop-findings.md#同路径响应式对照)。
- **FIR 管语义，IR 管执行。** 前端做好推断、子类型判断与诊断。IR 可以擦除投影视图，同时保留实际调用、构造、属性读写和类型判断所需的信息。公开 KLIB 契约、IDE 索引与运行时反射分别演进。
- **由最终打包器决定可达性。** 保持默认按文件输出 ESM、跨包共享 `@evil-kt/stdlib`，允许 JS/TS 直接引用标准库。改善输出布局时由 Vite、Bun 等工具验证裁剪结果。
- **双栈分工。** kjs 维护通用类型、链接和宿主能力，KVUE 维护 Vue API 的契约、组件实现、制包和适配器。两边用独立消费者复验。对不能修改的第三方库可按包、版本和声明签名补充契约。

## KSymbol 与跨语言语义

[工作清单](TODO.md#ksymbol-与跨语言语义) · [公共核心的边界](docs/evil-kt-core.md) · [现有 IDEA 来源记录](idea/src/SourceLinks.kt)

`TsType` 回答表达式具有什么类型。`KSymbol` 回答一处引用最终来自哪个逻辑声明、这个名字由谁决定。前者可以复用同形结构，后者必须保留来源。单运行时接入已[完成五组回归验收](docs/kmr.md#本地验收记录)。当前以 [Book.title 的 65 处用法](docs/kmr.md#集合vue-和作用域插槽) 检查声明、类型键、Kotlin 容器、泛型插槽和 Vue 虚拟文档的来源。

| 层次 | 职责 |
| --- | --- |
| `KSymbol`、`SymbolId`、`DeclarationId`（已接入单工程） | 区分模块、环境、容器、重载及真实声明位置。一次改名事务可跟踪身份，跨构建公开键允许变化 |
| `TsSymbol` 与宿主符号 | 对接 TS 的类型、值、命名空间以及 Kotlin FIR / PSI 声明。会话外只交换可序列化的身份、位置、文档版本和关系 |
| `KotlinBinding` 与 `TsView` | 描述 Kotlin 可见的签名、调用能力、适用上下文和当前表达式的视图。绑定或视图相同不能证明两个声明相同 |
| 引用与依赖 | 分开记录实际引用、查找过的名字与作用域、依赖的类型契约、生成文件归属。分别判断能否导航、改名、重新分析和热替换 |

### 用一次改名验证来源

在[跨语言书籍示例](examples/idea-references/src/Book.kt)上增加以下链路，验证从 Kotlin 属性声明以及可唯一定位的 JS、TS 和 Vue 引用发起重构。

```ts
import type { Book } from "./Book.kt"
export type Summary = Pick<Book, "title">
export const caption = (book: Summary) => book.title
```

| 操作 | 预期结果 |
| --- | --- |
| 将 `Book.title` 改成 `name` | 更新已证实来自它的 `Pick` 键、`book.title`、Vue 模板及回到 Kotlin 的投影访问。保留显式局部别名，整体撤销还原全部文件 |
| 同时存在 `Album.title`、独立的 `{ title: string }`、普通字符串 | 即使名字或形状相同，也不会一起改名 |
| 修改示例里的 `inventoryId` | `@JsName("code")` 固定的外部名继续为 `code`，导航仍可回到真实声明 |
| 存在无法证明来源的动态键、过期文档或失效提供者 | 明确显示覆盖范围和冲突，阻止不安全写入。缺少查询结果不能解释成零引用 |

### 统一的 TypeScript 前端

TS 6 在 Node 侧处理[声明和规则](docs/type-system.md)，JVM 优先局部求值。能保留简单泛型时先保留，再按访问展开复杂成员。已证明的错误直接诊断，无法判定时才按 `typescript.fallback` 选择 TS、`dynamic` 或报错。服务故障与取消单独处理。

CLI 和 IDEA 使用相同的 FIR 符号生成与作用域规则。`jsinfer` 与 `@JsSignature` 继续作为普通声明契约。扩展本地求值前按声明去重，区分已经解决、明确无效、需回退和局部 `dynamic` 的调用。用 [Vue 样例](benchmarks/vue-types/README.md)复核诊断和实际请求数，不能把单个库的命中率解释为 TypeScript 语言覆盖率。

### 跨模块的类型契约

下游 Kotlin 通过 `@JsView` 和 [KLIB 索引](tool/klib.mjs)恢复结构和泛型规则。TS 和 Node 通过同一份 [npm 包](examples/klib/README.md)的 `exports` 分别读取 `.d.mts` 和 ESM。验证新增来源关系时，移走上游源码和 TS 声明，再用 Kotlin 消费者检查类型能否恢复。缺少源码时应说明可达的声明位置，不能把二进制或生成文件当作可编辑源码。

对于能消除包装的 Kotlin 类，还要保存可恢复的外部类型来源、类型参数和适用条件。KMP 产出的普通 KLIB 可由二进制注解与已安装的 npm 声明建立关联。kjs 再导出的 KLIB 应复用索引，避免下游重新分析上游源码。对直接导出 `ref(1)` 的函数，TS 应能导入 Vue 的 `Ref<number>` 等价类型，读写与运行时一致。对仍可能带包装的基类，不承诺原生身份。

## 编译服务与增量更新

[工作清单](TODO.md#编译服务与增量更新) · [快照复用](benchmarks/ts-snapshots/README.md) · [源码增量边界](docs/source-tree.md)

目前 Vite 的 FIR 和 IR 可以常驻。已有独立声明快照且无需构造 TS Program 时，kjs 在第一次实际查询时启动 TS Worker，同一会话合并相同的并发请求。仍需测量带 TS 工程的启动成本、重复读取和内存，再决定是否引入可选的 `kjs daemon`。

| 持有者 | 可以共享 | 留在本地 |
| --- | --- | --- |
| CLI、Vite 与候选服务 | 版本化的工程图、依赖摘要、只读声明快照、导出索引和符号关系 | 可变 FIR / IR、插件实例、编译事务与上次成功产物 |
| IDEA | 模块配置、声明事实与按版本返回的查询结果 | PSI、IDE FIR Session、未保存文档、写操作和撤销 |
| TS 或其他语言提供者 | 能力说明、可移植类型与带版本的位置 | Program、Checker、虚拟文档及其会话句柄 |

缓存按工程、环境、编译器、依赖、选项与插件组合隔离。编辑器草稿不能污染磁盘构建。新增重载要能使过去未命中的查找失效。共享实例、未知 KSP 依赖或缺失的 IR 无法安全更新时，扩大重建范围并记录原因。只有编译和链接成功，Vite 才替换正在运行的模块。

`@KjsInline` 使调用方的 JS 依赖上游构造器、访问器以及转发链的方法体。即使公开 Kotlin 签名不变，也要在替换 KLIB 时丢弃旧的转发规则并重链接受影响调用方。类型契约变化还要通知 FIR、IDEA 和声明生成器。先保证与冷编译一致，再按 [INC-02](TODO.md#kmp-双栈与工作区) 缩小范围。

## 插件与宿主

[工作清单](TODO.md#插件与宿主) · [绑定插件](docs/binding-plugins.md) · [KVUE 编辑器适配器](examples/kvue-editor)

一个 npm 包可按需提供 KLIB、KSP、编译器插件、平台声明及绑定能力。下一步用同一份组件契约对照构建、编辑器与 HMR，明确各入口的版本、权限、来源和失效规则。继续遵守工程信任与插件筛选，诊断应能定位到提供能力的包。

先用 `BookCard.vue` 和 KVUE 复验属性、事件、插槽与泛型传递，再用一个普通 JS 库或第二个框架验证通用性。React、SolidJS 可以作为候选。Node.js、Bun 属于平台适配。Vue 模板语义由框架提供者负责，核心只消费经过映射的语义事实。

IDEA 保留原生编辑体验。TS 7 / ts-go、Volar 等提供者按能力接入，独立 LSP 可以显式限制到 Kotlin 能力。其他工具的限制不降低 IDEA 中的重构要求。详见[未来路线](TODO.md#p100-未来路线)。

### WebStorm 首个试用版本

先让前端开发者在 WebStorm 里打开含 `kotlin.json` 的 Vue 工程，在 `<script setup lang="kotlin">` 中声明 `User`，再从模板的 `{{ user. }}` 补全属性并跳回脚本中的声明。[IDE-12](TODO.md#插件与宿主) 以可安装的插件 ZIP 和真实编辑操作验收。

[现有 IDEA 插件](idea/resources/META-INF/plugin.xml)依赖 Java 和官方 Kotlin 插件。WebStorm 2026.3 自带 [Vue 支持](https://www.jetbrains.com/help/webstorm/vue-js.html)，但未捆绑这两个依赖。[WebStorm 预览版](experiments/webstorm/README.md)从[仓内源码](experiments/webstorm/vendor/kotlin/README.md)构建独立 Kotlin PSI 和同进程 FIR，在 IDE 中读取 Kotlin/JS KLIB 元数据。受信工程根据 Vue 脚本语言自动启用分析，项目的 npm 适配器在 Node 中提取脚本和模板区间。分析结果按文档版本和 UTF-16 区间映射回原文。

平台测试已覆盖单文件补全、诊断、跳转和撤销。下一步用完整 kjs 前端对照 npm 类型和跨文件引用，再决定哪些语义需要独立 JVM。首版无需等待完整 LSP 或 JS/Wasm 语言服务。Kotlin PSI 的归属遵循[宿主与适配](docs/evil-kt-core.md#宿主与适配)。

## 现代 JavaScript 代码生成

[工作清单](TODO.md#现代-javascript-代码生成) · [现有编译阶段](compiler/backend/JsPipeline.kt) · [互操作实测](docs/interop-round.md)

[JS-02](TODO.md#原生类型表示) 的局部转换已由 `@KjsInline` 提前验证。正确性直接影响当前互操作，已通过两个 Kotlin 版本的链接验收。完整体积对比、纯记录、大范围代码生成和运行时专项仍在 P3，均不阻塞两个 P0。

### 先比较同一段程序

```kotlin
data class Book(val id: Int, var title: String)
fun rename(book: Book, title: String): Book {
    book.title = title
    return book
}
```

先看 JS 调用方能否读写 `book.title`、`rename(book, "new") === book` 是否成立，再从 Kotlin 检查 `copy`、解构、`equals`、`hashCode` 和 `is`。加入一个用 getter 记录读取次数的反例，防止优化重复求值。用同一个 TS 消费端检查 `.d.mts`，用两个独立 npm 包检查构造器身份和初始化次数。

保留三组产物。0.0.4 提供 Kotlin 行为基准，手写 ESM 展示 JS 使用方式，实验输出只改变待测的生成步骤。分别记录直接 JS、运行时依赖、最终包和 gzip 字节数，以及冷编译和单文件重建成本。手写样例如果省略了 Kotlin 能力，要单列相应成本。

### 逐项决定语言表示

| 议题 | 已有行为与下一步判断 |
| --- | --- |
| class、data class、`@JsObject` | 已保留公开属性名和显式 `@JsName`，静态键 `jsObject` 能生成空原型对象。先试显式选择纯记录语义，核对构造校验、原型、枚举、JSON、复制和类型判断。普通 data class 不默认变成字面量 |
| sealed 与 enum | 先在 TS 声明与 JS 边界验证可辨识联合、字面量枚举、穷尽分支和反向转换。保留 Kotlin 侧分支身份与枚举对象行为 |
| 缺失值 | 前端已区分可选、`undefined` 和 `null`。继续核对运行时缺键、显式传值、默认参数、写回和跨包声明能否往返 |
| 集合 | 已有原生 Array、Map、Set 子类。逐个判断哪些操作可直接使用 JS 方法。检查越界、惰性、只读限制、结构相等、对象键和 `SameValueZero` 差异 |
| 协程 | 已有 `suspend` 与 Promise 双向桥接。以直接生成 `async/await` 为实验，保留 Kotlin 内部 `Unit`、JS `undefined`、显式等待、拒绝传播、回调参数数量和取消语义 |
| 反射与体积 | [KModuleMetadata 实验](experiments/reflection/README.md)已可跨 KLIB 读取类型、注解和默认参数。要单独评估多库注册和成员保留。标准库布局另按 RT-05 比较，避免把反射元数据强加给所有使用方 |

### 协程与 Promise

`suspend fun load(): Book` 与 `fun load(): Promise<Book>` 在 JS 侧可以有相同签名。Kotlin 侧仍要区分挂起上下文与可保存、可显式等待的 Promise。JS 回调允许忽略返回值时，仍须区分宿主是否等待、处理拒绝或负责取消。候选生成方式应通过[回调验收矩阵](TODO.md#cor-05-回调验收矩阵)，确保 Kotlin 内部挂起约定不会泄漏到 JS。

## 远期研究

### 何时需要独立后端

[JS-09 与 FUT-07](TODO.md#p100-未来路线) 均为 P100。当前不启动原型，也不为它迁移既有编译链。即使出现一处上游生成限制，也优先用现有驱动、局部转换或明确的互操作契约处理。只有多组高价值用例持续受阻，且现有路径的对照数据能说明问题时，再评估有限 IR 到 ESM 的原型。是否长期维护还需单独衡量语言覆盖、跨包 ABI、源码映射、增量更新、用户收益和版本升级成本。
