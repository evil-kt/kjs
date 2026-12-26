# kjs 技术路线与设计取舍

**目标是让 Kotlin 成为 JavaScript 工程里可以直接使用的语言。** 应用用 npm 生态管理依赖，Kotlin 与 JS、TS、Vue 可以互相调用。在 IntelliJ IDEA 中，开发者应能像处理 Kotlin/JVM 工程一样，沿真实声明导航、检查、重构和撤销。CLI 命令和[仓库](https://github.com/evil-kt/kjs)继续使用 `kjs`。

[0.0.4](https://github.com/evil-kt/kjs/releases/tag/v0.0.4) 已经能脱离源码仓库开发 KVUE 书架。下一轮优先研究 **现代 JavaScript 代码生成**，并用跨语言符号和 KMP 兼容性两组实验约束设计。每项工作的状态、优先级和前置条件只在 [TODO](TODO.md#从哪里开始) 维护。下面的顺序表示技术依赖，版本和日期尚未排定。

## 下一轮先回答三个问题

| 起点 | 要做的最小验证 | 根据结果决定什么 |
| --- | --- | --- |
| [JS-01、JS-02](TODO.md#现代-javascript-代码生成) | 同一份 `Book` Kotlin 源码，比较 0.0.4、现有 IR 扩展优化后的 ESM 和手写 JS。逐项核对读写、方法调用、模块初始化与产物大小 | 哪些问题能在现有后端解决，哪些确实需要控制 JS 生成 |
| [KS-01、KS-02](TODO.md#ksymbol-与跨语言语义) | 将 `Book.title` 经 `Pick<Book, "title">` 传到 Vue 模板，再加入同名的 `Album.title` | 哪些关系足以支持导航、影响分析或安全改名 |
| [KMP-01、WS-03](TODO.md#kmp-双栈与工作区) | 同一份上游 JS KLIB 交给传统 Kotlin/JS 与 kjs 分别链接。替换本地产物，观察 CLI、IDEA 与 Vite | 什么范围能复用同一二进制，何时需要分开构建 |

三组都能从当前版本开始。先拿到代码生成差异、带来源的引用清单和双向链接结果，再决定要不要增加后端、协议或发布变体。编译服务与框架插件可以先改进现有实现，跨进程共享和公开扩展接口等到有实际使用方再定。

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

## 现代 JavaScript 代码生成

[工作清单](TODO.md#现代-javascript-代码生成) · [现有编译阶段](compiler/backend/JsPipeline.kt) · [互操作实测](docs/interop-round.md)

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

### 何时需要独立后端

1. **先复用现有驱动。** 使用现有 FIR、KLIB、IR 和 [JS 驱动](compiler/backend/JsDriver.kt)，从一处能复现的冗余调用或包装入手。若已有配置或局部 IR 转换足够，保留这条路径。
2. **有证据再试独立生成。** 若相同问题仍由上游 JS 生成阶段引入，保留最小复现，在隔离实验中仅替换有限 IR 子集到 ESM 的生成。先覆盖一个模块的类、函数、导入和导出。遇到不支持的 IR 时，明确拒绝或整模块交回原驱动，避免混用不一致的 ABI。
3. **最后决定是否维护第二套后端。** 需要同时看到可复现收益、完整语义对照、跨模块链接、源码映射、声明、增量与升级成本。任一关键契约无法满足，保留已有后端并记录原因。正式路径继续使用原版 Kotlin 编译器类。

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

## KMP 双栈与工作区

[工作清单](TODO.md#kmp-双栈与工作区) · [传统 KLIB 兼容范围](docs/native-interop.md#兼容范围) · [现有 ABI 用例](integration/stdlib-abi.test.mjs)

**一个 KMP 源码工程能否只构建一份 JS KLIB，同时服务 Maven / Gradle 与 npm / kjs？** 0.0.4 已验证部分传统 KLIB 和跨包集合用例。验证结论必须区分同一份源码、同一个 KLIB 文件和同一个 JS 运行时实例。

| 生产者 | 传统 Kotlin/JS 消费 | kjs 消费 |
| --- | --- | --- |
| 上游 Kotlin/JS 编译出的 KLIB | 原工具链对照 | 核对标准库替换、inline、继承及成员引用 |
| kjs 编译出的 KLIB | 验证是否依赖 kjs 专有声明、ABI 或插件 | 验证索引、共享运行时、JS 与 TS 消费 |

每行的两个消费者必须读取 **同一摘要** 的 KLIB，首次对照锁定相同 Kotlin 版本。分开记录解析、链接、运行、IDEA 体验和所需插件。纯 TS 消费 ESM 成功不能替代 Kotlin 链接测试。

按实际结果选择单一 KLIB、标明限制的兼容子集，或从同一源码产生两种可区分的构件。遇到不兼容的基类、已内联实现、标准库 ABI 或插件要求时，给出模块、来源和修复建议。分别记录 Maven 坐标、npm 版本与实际 JS 入口。双渠道发布规范保留到 P10，近期先打通本地 KMP 产物更新。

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
