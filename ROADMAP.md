# kjs 技术路线与设计取舍

**目标是让 Kotlin 成为 JavaScript 工程里可以直接使用的语言。** 应用用 npm 生态管理依赖，Kotlin 与 JS、TS、Vue 可以互相调用。在 IntelliJ IDEA 中，开发者应能像处理 Kotlin/JVM 工程一样，沿真实声明导航、检查、重构和撤销。CLI 命令和[仓库](https://github.com/evil-kt/kjs)继续使用 `kjs`。

[0.0.4](https://github.com/evil-kt/kjs/releases/tag/v0.0.4) 已能脱离源码仓库开发 KVUE 书架。**近期目标是让现有 JS 库在 Kotlin 中更好用，让同一套 KVUE 组件能通过 Gradle 和 kjs 两条路径交付。** 继续用现有 Kotlin/JS 后端，遇到能复现的互操作问题再改对应环节。任务状态、依赖和验收条件见 [TODO](TODO.md#从哪里开始)。

## 下一轮先回答三个问题

| 先用什么验证 | 想让使用者做到什么 | 首批交付 |
| --- | --- | --- |
| [`jso` 与 JS 调用边界](TODO.md#javascript-实际互操作) | 用原有导入得到嵌套补全，写错字段时定位到源码，JS 仍收到原来的对象 | 有来源的类型契约、读写反例与 JS 对照 |
| [ElTable 和组件回调](TODO.md#javascript-实际互操作) | 让行类型贯穿集合、列名、插槽及回写。明确何时可直接传入，何时必须显式适配 | 真实表格、Vue 代理和回调的双向验收 |
| [KVUE 双栈](TODO.md#kvue-双栈) | 组件只写一次。KMP 用户继续用 Gradle，kjs 应用只安装 npm 依赖即可构建 | 同源组件、可核对的依赖清单和两个独立消费者 |

优先从 `jso` 和 `BookBadge` 开始。遇到问题先定位丢失信息的环节，检查外部声明、Kotlin 投影、生成的调用、运行时对象和 Vue 的访问路径。`KSymbol`、编译服务和通用插件能力围绕这些用例按需推进。独立后端原型和长期维护决策均推至 P100，不进入当前实验、版本排期或验收前置条件。

## JavaScript 实际互操作

[工作清单](TODO.md#javascript-实际互操作) · [现有 KVUE jso 示例](examples/kvue-jso/README.md) · [ElTable 实测](benchmarks/native-interop/README.md) · [组件绑定](docs/binding-plugins.md)

### 从真实调用出发

1. **对象构造。** KVUE 副本通过[独立注解包](packages/annotations/README.md)在原有 `jso` 上标注 `@JsSignature`，继续返回 `dynamic`。kjs 通过 KLIB 中的函数声明恢复嵌套补全与读写检查，Gradle / KMP 沿用原语义。未标注的旧包保持 `dynamic`，需要投影时仍可用 [Jso.kt](examples/kvue-jso/src/Jso.kt) 转发。
2. **表格与插槽。** 已有实测直接把 Kotlin 行对象与集合交给 Element Plus，读写和 Vue 更新与等价 JS 一致。现有 KVUE 表格绑定仍在 `data: Array<Any>`、`prop: String`、`row: dynamic` 处丢失关联。先验证外部契约能否让 `data` 确定行类型 `T`，再让列名、`rowKey`、默认插槽和事件使用同一份 `T`。若真实 Kotlin 参数类型就不接受某个容器，必须提供类型安全的显式入口或报告限制。
3. **双向调用。** 用 TS 库读取并修改 Kotlin 对象，再从 Kotlin 调用 TS 回调。分别验证属性缺失、显式 `undefined`、`null`、默认参数、同步返回、抛错和 Promise 拒绝。以真实调用参数、返回值和错误传播为准，同时核对 IDE、CLI 和 `.d.mts`。

### 互操作的验收边界

| 观察点 | 正例 | 必须保留的反例 |
| --- | --- | --- |
| 类型与值 | `book.info.page` 保留数字类型，表格插槽只提示该表的字段 | `row.email`、只读写入和内层表格误用外层行字段要报错。无法证明的动态键不能伪造精确类型 |
| 行对象与容器 | JS 修改同一行的公开可写字段，Kotlin 从原引用读回 | 元素相同不代表容器相同。复制出的数组可以用于快照，不能承诺 JS 的 `push`、替换或清空会写回原列表 |
| 原值与代理 | 比较 Vue 单元格文本、回调和通知次数，覆盖追加、替换、清空和重新赋值 | 同样绕过代理时，两种语言都不触发更新属于对照结果。不得用强制刷新掩盖差异 |

Kotlin 程序在两条构建路径中应保留业务语义。kjs 已有的原生集合、公开属性、`TsType`、`KotlinBinding` 和挂起桥接可以直接用。若仅有类型信息丢失，先补调用契约。若对象在边界已经被复制，修复表示或明确快照语义。对有实际收益的局部 FIR、IR、标准库调整使用同一组调用复验。

## KMP 双栈与工作区

[KVUE 工作清单](TODO.md#kvue-双栈) · [后续通用验证](TODO.md#kmp-双栈与工作区) · [打包原型](packages/kvue/pack.mjs) · [产物锁](packages/kvue/artifacts.lock.json)

### 推荐的 KVUE 双栈方案

**KVUE 继续由 KMP 工程维护。每个运行库模块先生产一份 JS KLIB，Maven 与 npm 引用同一批已校验的二进制。** Gradle 与 kjs 各自负责依赖装配、调用插件、链接标准库和接入 IDE。先验证这个方案能支持的范围，有明确的不兼容用例才为受影响的模块增加变体。

| 责任 | Gradle / Maven | kjs / npm |
| --- | --- | --- |
| 上游构建 | 保留 KMP 源集、Maven 模块及 Gradle 插件 | 由同一构建的制包任务读取 JS 目标产物和版本清单。以已有 Maven 构件重打包作为过渡 |
| 运行库 | 解析 `kvue-runtime` 和 `kvui` 的 JS 变体 | 归档内放置相同的 `kvue-runtime-js`、`kvui-js` KLIB。用 [kjs 清单](packages/kvue/package.json)声明 DOM 需求、依赖角色与 HMR 信息 |
| 构建工具 | Gradle 插件按消费端 Kotlin 版本选择编译器插件并接入 KSP | 由 kjs 发现处理器、编译器插件和共享依赖。按消费端版本核验兼容组合，不能只按框架版本选 JAR |
| JS 运行时 | 应用工具链链接自己的 Kotlin/JS 标准库和 Vue | kjs 链接匹配的 `@evil-kt/stdlib`。Vue 由应用提供，核对 DOM KLIB 去重和 Vue 实例身份。框架包避免内联另一份运行时 |
| 类型与编辑 | 在 JS 源集按需依赖轻量注解，保留普通 Kotlin 声明、KVUE 生成器与原有 IDE 支持 | 从 KLIB 读取函数签名。npm 适配器负责额外的组件投影、未保存编辑与导航，KSP 和编译器插件仍负责正式构建 |

KMP 库可按函数选择是否提供类型契约。公开 API 无需使用 `jsinfer`，上游无需加载 kjs 运行时或编辑器。不能修改的库仍可探索由适配包按模块、版本和声明签名补充契约。对同一组件应只有一个生成实现和一个编辑期声明提供者。两个 IDE 插件的共存行为仍需专门验证。

首个制包验证保留现有的一个聚合包。将 KLIB 放入 `klib/`，编译器插件与 KSP 处理器分别放入 `compiler/` 和 `ksp/`，共享依赖放入 `shared/`。通过 `kjs.integrity` 记录摘要，Vue 使用 `peerDependencies`。编辑器适配器暂时独立交付。上游由同一份构建产物生成两套清单，分别用干净消费者验证，再由 KVUE 项目决定真实发布。两个渠道的版本号一致仍须核对实际文件。

当前 [KVUE npm 清单](packages/kvue/package.json)是 kjs 仓内的私有制包模板，书架用本地归档和[独立编辑器适配器](examples/kvue-editor)。[示例应用](examples/kvue-vite/package.json)已经能离线消费准备好的依赖。正式双渠道发布、直接从公共 npm 安装 KVUE 和完整兼容矩阵仍待验证。kjs 应用无需运行 Gradle，也无需在安装时解析 Maven 坐标。

### 已做的双端对照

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

这说明同一 KLIB 可以支撑这组组件操作，同时两边应用交给 JS 的对象形态仍可能不同。公共组件契约要区分只读快照和需要原地写回的值。先在两边给出可验证的显式表示，kjs 对已经满足要求的值保留原引用。该实验只检查 VNode 属性和调用，没有挂载 DOM。浏览器渲染、插件变体和跨版本兼容由 KVUE-01、KVUE-02 与 PLUG-01 继续验证。

### 何时需要分开构建

先把失败定位到类型契约、KSP 生成、编译器插件、KLIB ABI、标准库链接或 JS 数据边界。类型和编辑体验差异优先在适配器中处理。插件不兼容时单独选匹配的 JAR。仅当 KLIB 自身依赖特定基类、已内联实现或运行时符号，且现有链接方式无法保证行为时，再为该模块评估两份 KLIB。禁止静默替换或同时加载冲突变体。

[通用兼容实验](integration/stdlib-abi.test.mjs)保留以下扩展矩阵，排在真实 KVUE 两端消费之后。行内两个消费者使用同一摘要的归档。分别记录解析、链接、运行和 IDE 结果。

| 生产者 | 传统 Kotlin/JS 消费 | kjs 消费 |
| --- | --- | --- |
| 上游 Kotlin/JS 编译出的 KLIB | 原工具链对照 | 核对标准库替换、inline、继承及成员引用 |
| kjs 编译出的 KLIB | 验证是否依赖 kjs 专有声明、ABI 或插件 | 验证索引、共享运行时、JS 与 TS 消费 |

同一桥接层通过验证后再研究反向消费。kjs 生成的 KLIB 能否交给传统 Kotlin/JS、公开发布时如何标注变体，分别由 KMP-01、KMP-02 和 REL-01 跟踪。

## 目前能用到哪里

| 0.0.4 已验证 | 当前边界 |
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
- **工作范围为 kjs。** KVUE 继续作为 Kotlin Multiplatform 项目和评估对象。使用已发布产物、独立样例或可丢弃的副本。无需改动原 KVUE 工程、处理器、组件声明或发布方式。

## KSymbol 与跨语言语义

[工作清单](TODO.md#ksymbol-与跨语言语义) · [公共核心的边界](docs/evil-kt-core.md) · [现有 IDEA 来源记录](idea/src/SourceLinks.kt)

`TsType` 回答表达式具有什么类型。`KSymbol` 要回答一处引用最终来自哪个逻辑声明、这个名字由谁决定。前者可以复用同形结构，后者必须保留来源。先用 kjs 内的真实声明和现有引用通道验证，公共核心的提取等到 kgo 或 KSharp 有相同需求和对照用例时再决定。

| 层次 | 职责 |
| --- | --- |
| `KSymbol`、`SymbolId`、`DeclarationId`（计划） | 区分模块、环境、容器、重载及真实声明位置。一次改名事务可跟踪身份，跨构建公开键允许变化 |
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

## 编译服务与增量更新

[工作清单](TODO.md#编译服务与增量更新) · [快照复用](benchmarks/ts-snapshots/README.md) · [源码增量边界](docs/source-tree.md)

目前 Vite 的 FIR 和 IR 可以常驻。计划先推迟 TS 查询工作线程的启动，测量启动时间、重复读取、内存和服务恢复，再决定是否引入可选的 `kjs daemon`。如果引入，CLI、Vite、IDEA 和未来的 VS Code 客户端按需交换分析结果，仍允许单个工程独立编译。

| 持有者 | 可以共享 | 留在本地 |
| --- | --- | --- |
| CLI、Vite 与候选服务 | 版本化的工程图、依赖摘要、只读声明快照、导出索引和符号关系 | 可变 FIR / IR、插件实例、编译事务与上次成功产物 |
| IDEA | 模块配置、声明事实与按版本返回的查询结果 | PSI、IDE FIR Session、未保存文档、写操作和撤销 |
| TS 或其他语言提供者 | 能力说明、可移植类型与带版本的位置 | Program、Checker、虚拟文档及其会话句柄 |

缓存按工程、环境、编译器、依赖、选项与插件组合隔离。编辑器草稿不能污染磁盘构建。新增重载要能使过去未命中的查找失效。共享实例、未知 KSP 依赖或缺失的 IR 无法安全更新时，扩大重建范围并记录原因。只有编译和链接成功，Vite 才替换正在运行的模块。

## 插件与宿主

[工作清单](TODO.md#插件与宿主) · [绑定插件](docs/binding-plugins.md) · [KVUE 编辑器适配器](examples/kvue-editor)

一个 npm 包可按需提供 KLIB、KSP、编译器插件、平台声明及绑定能力。下一步用同一份组件契约对照构建、编辑器与 HMR，明确各入口的版本、权限、来源和失效规则。继续遵守工程信任与插件筛选，诊断应能定位到提供能力的包。

先用 `BookCard.vue` 和 KVUE 复验属性、事件、插槽与泛型传递，再用一个普通 JS 库或第二个框架验证通用性。React、SolidJS 可以作为候选。Node.js、Bun 属于平台适配。Vue 模板语义由框架提供者负责，核心只消费经过映射的语义事实。

IDEA 保留原生编辑体验。TS 7 / ts-go、Volar 等提供者按能力接入，独立 LSP 可以显式限制到 Kotlin 能力。其他工具的限制不降低 IDEA 中的重构要求。详见[未来路线](TODO.md#p100-未来路线)。

## 现代 JavaScript 代码生成

[工作清单](TODO.md#现代-javascript-代码生成) · [现有编译阶段](compiler/backend/JsPipeline.kt) · [互操作实测](docs/interop-round.md)

以下为演示阶段稳定后的专项研究。只有确认现有互操作存在可观察的问题或代价，才对相应调用做对照。近期的类型、插件和双栈任务不依赖 JS-01、JS-02 或任何新生成路径。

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
