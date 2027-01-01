# 以 KMR 承载 kjs

以接入 KMR 前的 kjs 0.0.7（`5ec21da`）为功能基线，按单运行时验收。一项能力需要同时保留原有的成功结果、错误诊断与编辑体验。用户安装生成的 npm 包和 IDEA 插件后无需安装 Gradle、Maven 或 KMR 插件。

## 完整验收

先完成下方的本地构建准备。在 kjs 根目录运行 `npm run test:kmr`。可用 `npm run test:kmr -- --list` 查看命令，或用 `npm run test:kmr -- core idea` 复跑指定组。每次执行在 `.kjs/kmr-parity/result.json` 记录进度、退出状态和耗时。只有同一次执行跑完五组才把 `complete` 标为真。

| 组 | 验收范围 |
| --- | --- |
| `core` | 单元测试、TS 6 对照、FIR 类型矩阵、Vue 136 个调用的逐项比较 |
| `integration` | 常规编译和检查、JS/TS 双向导入、声明、KLIB、插件与 DSL、协程、原生集合、运行时、安装、工作区、Vite 和 HMR |
| `incremental` | 常驻 FIR 和 IR、按文件输出、ABI 失效、增删移动文件与干净构建对照 |
| `idea` | 工程识别、依赖、补全、诊断、导航、引用和重构、未保存声明、组件、不同环境与跨包消费 |
| `packages` | CLI 归档与独立安装插件、外部消费工程、KLIB、Vite、项目语言版本切换及 65 处引用回归 |

### 本地验收记录

[PR #174](https://github.com/evil-kt/kjs/pull/174) 的提交 `7709697` 在 macOS arm64、Node.js 24.24.0、Java 21 和 IDEA 2026.3 下执行一次 `npm run test:kmr`，五组 49 步全部通过，`complete: true`。当时包内版本仍为 0.0.7。结果包括 175 项单测、186 项集成测试、25 个 IDEA 场景和 9 项仓外预览。Vue 136 个调用无新增回退。开发版和安装版分别验证 65 处引用与 63 个改名入口。

模块模式首次打开 TS 时能读取 Kotlin 草稿，强制重启后也能恢复。多环境导入的断言通过，日志中仍有 5 条 `StableModuleNameProvider` 的 HMPP 模块名回退记录。此项在 0.0.7 对照中也存在。

#### 早期分组验收

以下记录来自 kjs `dc9c401` 和 KMR `3cd22be`，修复或隔离后单独复跑失败项。

| 范围 | 结果 |
| --- | --- |
| 通用模型与类型 | KMR 100 项、kjs 单测 160 项通过。TS 6 对照 147 项，含 18 个错误输入，结果无分歧 |
| Vue | 直接检出 `5ec21da`，逐项比较 136 个调用的诊断、路径和结果。127 个能生成 KLIB，9 个按基线拒绝，125 个离线用例均一致 |
| 集成 | 首轮 178 项中 174 项通过。两项遇到编译中源码变化，一项丢失泛型字段诊断，一项超时。四项均按原断言复跑通过。新增的 KMR 类链接检查另行通过 |
| 增量 | FIR、IR、文件、ABI 与文件树对照通过。修复移动组件导致的入口导出次序差异后，文件树四项逐字节对照通过 |
| 编辑器 | 23 个开发场景分组通过。嵌套对象赋值保留字段级诊断。保存后直接导入和虚拟模块首次补全连续三轮通过 |
| 安装包 | 干净检出制包。仓外 9 项检测、安装版书架、KVUE 编辑器适配、项目语言版本切换和 44 处引用回归通过 |

本地并行跑多个 JVM 会影响有时限的测试。复验时保留原时限，将本地 KLIB 监听、Vue 草稿刷新和独立 IDEA 导入等场景分开执行。以上只覆盖已有功能与测试样本，未测量本轮改动的独立性能开销。

### 职责与检查

- [KmrProjection](../compiler/fir/KmrProjection.kt) 接收当前工程的语言实现。`TsType` 直接实现 KMR 的 `KType`。成员作用域保留读取类型、写入类型和原始 TS 契约。精确解析和补全共用同一个作用域。延迟成员仍按需交给提供者求值。
- [Inference](../compiler/fir/Inference.kt) 将绑定、实参、类型参数、原生载体与未保存的改名映射交给每个环境独立的 KMR 求值会话。TS 规则、回退策略和 JS 调用约定归 kjs。通信失败不进入结果缓存。
- [SourceAbi](../compiler/dev/SourceAbi.kt) 将 K2 的查找记录、显式导入及声明名交给 KMR 反向索引。只有接受本轮编译结果后才更新索引。Kotlin/JS 编译器继续负责 FIR、IR 和 KLIB，Vite 负责模块图与热更新。
- [宿主测试](../integration/kmr-host.test.mjs) 核对普通编译器、常驻进程和编辑器导入入口的类链接及依赖字节。IDEA 持有 KMR 和 Kotlin 插件，项目语言包只包含该版本的求值规则。编译时显式禁用 kjs 编译器插件的工程保留原有选项。

## 本地复验

单独检出 kjs 即可构建。以下示例使用 Node.js 24 和 Java 21。kjs 优先使用可用的本机 Java，也能下载锁定的运行时。构建和测试插件还需要 IntelliJ IDEA 2026.3，可用 `IDEA_HOME` 指定安装目录。无需 Gradle、Maven Local 或相邻的 KMR 仓库。

```sh
npm ci --ignore-scripts
npm run build:cli
node --test --test-concurrency=1 test/kmr-sources.test.mjs integration/kmr-source-build.test.mjs integration/kmr-host.test.mjs
npm run build:idea
node scripts/idea-release.mjs

# 以下命令只复验符号追踪子集
node --test test/idea-references.test.mjs integration/kmr-projections.test.mjs
npm run test:idea:references
npm run test:idea:kmr
npm run test:idea:flow
npm run test:idea:calls
npm run test:idea:higher
npm run test:idea:containers
npm run test:idea:slots
```

### 从源码构建 KMR

[选取脚本](../scripts/kmr-sources.mjs)从 KMR 工作树选取公共源码及两个 JVM 文件。仓内的 [源码快照](../vendor/kmr) 采用上游目录结构，保留 Apache 2.0 许可证。版本和 SHA-256 见[锁文件](../vendor/kmr/kmr.lock.json)。该快照取自本地开发中的 KMR，复现依据为源码内容摘要。

| 输入 | 用途 |
| --- | --- |
| `type`、`model`、`analysis` | 类型、声明、调用与前端数据 |
| `flow`、`lookup`、`symbols`、`projection`、`session`、`sync`、`editing` | 来源、查找、投影、缓存和编辑预览 |
| `JvmMonitor.kt` | 为公共同步接口提供 JVM 的 `actual` 实现 |
| `FirSnapshots.kt` | 在 CLI 执行编辑器导入时从官方 K2 会话获取声明。IDEA 插件 ZIP 排除这部分 |

[构建脚本](../scripts/prepare-kmr.mjs)调用 [kjs 锁定的编译器](../toolchain.lock.json)，用 `K2JVMCompiler` 同时编译公共源码与 JVM 适配层，生成 `lib/kjs-kmr.jar`。首次构建可能从 Maven Central 下载 Kotlin 编译器依赖，缓存可通过 `KJS_CACHE` 指定。缓存齐备后可设置 `KJS_OFFLINE=1`。源码、构建脚本、工具链锁或 JAR 内容改变时重新编译。

CLI 归档包含编译后的 KMR。IDEA 插件从同一产物提取公共模型和编辑能力。两者均记录源码摘要，制包验收时与选中的源码比对。应用工程无需访问 KMR 源码。用 `npm run test:idea:installed` 对独立安装的 CLI 和插件做书架验收。

### 本地联调与更新快照

设置 `KMR_HOME` 后，构建直接读取指定工作树中已保存的 Kotlin 源码，包括未提交的变更。只使用可信的本地目录。该选项不改写仓内快照。取消设置后，再次构建会按锁文件恢复默认版本。

```sh
KMR_HOME=../kmr npm run build:cli
KMR_HOME=../kmr npm run test:idea:slots
```

确认需要升级仓内快照后，显式同步并审查变更。上游新增源码单元或移动目录时同步调整选取脚本。版本变化时更新 [kmrVersion](../tool/kmr.mjs)。

```sh
npm run sync:kmr -- ../kmr
git status --short -- vendor/kmr
npm run build:cli
```

## Book.title

原始 [Book 示例](../examples/idea-references) 有 10 处静态引用。`test:idea:kmr` 额外把 [roundtrip](../examples/idea-references/roundtrip) 中的三个文件放进隔离工程的 `src`，增加 4 处引用。

- [summary.ts](../examples/idea-references/roundtrip/summary.ts) 中的 `Pick<Book, "title">` 保留原声明来源。
- [ReadSummary.kt](../examples/idea-references/roundtrip/ReadSummary.kt) 通过导入别名接收返回值，分别在局部 `val` 和直接调用上读取属性。同名局部函数仍指向独立属性。
- [SummaryCard.vue](../examples/idea-references/roundtrip/SummaryCard.vue) 从模板读取投影。Vue 适配器只提交能映射回原始文档的位置。

同时验证类型错误、只读约束、无关同名字段、歧义拒绝、固定外部名、连续改名、撤销、重做和改名后的重新编译。

## 穿过泛型和局部赋值

`npm run test:idea:flow` 将 [flow](../examples/idea-references/flow) 追加到往返示例中。`Book.title` 增加 1 处 TS 类型键和 8 处 Kotlin 读取，共 23 处。打开 [Flow.kt](../examples/idea-references/flow/Flow.kt) 可以对比 `Book` 和 `Album` 的同形投影。

1. K2 和 TS Checker 分别验证被调用的单参数泛型函数是否原样返回该参数。别名和函数名不影响判断。只有签名、返回新对象或改变参数的函数不能证明透传。
2. [KotlinFlow](../idea/src/KotlinFlow.kt) 在 IDEA 现有 K2 分析会话中读取函数控制流图。KMR 按每次读取的位置反向查找可达赋值，复制变量保留复制当时的来源。汇合时按原始符号判定是否唯一。
3. 混合 `Book` 与 `Album` 的路径仍保留候选，禁用无法确定的跨语言改名。如果一个局部 `var` 的推断类型依赖两者具有相同字段名，单独改名会使赋值不兼容。即使各次读取都能单独导航，也应先拆开这个变量。

## 跨文件调用与闭包

`npm run test:idea:calls` 在前一组工程中加入 [CallHelpers.kt](../examples/idea-references/calls/CallHelpers.kt) 和 [Calls.kt](../examples/idea-references/calls/Calls.kt)。调用方只引用 Kotlin 函数。新增 11 处 `Book.title`，合计 34 处。同时检查新文件中的 4 处 `Album.title` 各自跳回 Album，重命名 Book 时保持原样。

- KMR 将辅助函数的返回值归约为具体来源和参数位置。K2 在每个调用点给出实际声明与实参映射，支持命名参数、局部不可变别名、简单分支及嵌套调用。修改辅助函数后，使用该摘要的文件重新分析。
- [InvocationFlows](../idea/src/InvocationFlows.kt) 使用解析后的标准库符号和 K2 的 `EXACTLY_ONCE` 契约连接闭包的控制流。`let` 和 `run` 取闭包结果，`also` 保留进入闭包前的接收者。作用域内的参数和隐式接收者按对应的函数绑定。
- 分支合并、提前返回或回调逃逸导致来源无法确定时，禁止基于该位置自动改名。同形赋值冲突单独检查。
- 连续改名期间，IDE 依据已跟踪的 Kotlin 声明更新类型计划中的索引键和 `keyof` 约束键。未保存的草稿不写回磁盘上的声明。

## 多次调用和高阶函数

`npm run test:idea:higher` 加入 [Higher.kt](../examples/idea-references/higher/Higher.kt) 和 [HigherHelpers.kt](../examples/idea-references/higher/HigherHelpers.kt)，新增 10 处 `Book.title` 和 3 处 `Album.title`。在 IDEA 中查找 `Book.title` 共得到 44 处引用，包含 Kotlin、JS、TS 和 Vue。重复调用同一闭包只算一次闭包体内的源码引用。

[CallbackPlanner](../idea/src/CallbackPlanner.kt) 根据 K2 解析出的函数和实参，识别局部 `val`、回调参数、顺序调用和返回闭包。KMR 的 `InvocationGraph` 为每次调用分配独立的控制流位置。调用之间共用捕获变量，每次执行重新分配闭包内部的局部变量。

| 写法 | 来源判断 |
| --- | --- |
| `val read = { slot }`，分别读取两处 `read().title` | 每处读取使用调用时的 `slot`，可以分别跳到 Book 和 Album |
| `invokeNow(read)`、`twice(read)` | 按辅助函数体内的实际调用顺序传播读写，取返回的那次结果 |
| `forwardMap(a) { value -> identity(value) }` | 辅助函数按名称重排参数并转交给 `mapValue`，仍从 `a` 追踪到 Book |
| `remember(slot)` | 保存创建闭包时传入的值 |
| `postpone(read)`、`wrap(read)` | 在返回的回调被调用时读取捕获变量 |
| `val shared = { slot.title }` | 合并同一源码位置的所有执行结果。来源不唯一或不完整时禁止自动改名 |

[IDEA 测试](../idea/test/HigherScopesTest.kt) 还会在未保存的文件中替换高阶函数体，确认旧的调用结论失效。另一个反例将闭包加入队列，修改捕获变量后再取出执行。闭包体内同一处 `slot.title` 可能指向 Book 或 Album，不能安全地只改其中一个。即使两处调用各有唯一导航目标，如果改名会破坏变量赋值的类型兼容性，仍会阻止改名。

## 集合、Vue 和作用域插槽

`npm run test:idea:containers` 在 44 处用法的基础上加入 [投影容器](../examples/idea-references/containers/Containers.kt) 和 [Kotlin 原生引用](../examples/idea-references/containers/NativeReads.kt)，共 58 处。[ContainerPaths](../idea/src/ContainerPaths.kt) 用 K2 解析后的调用目标区分集合元素和容器属性，识别 Vue 的 `ref`、`computed`、`unref` 等操作。局部同名函数没有这些语义。发现别名写入、重赋值或多个不同来源时，先检查全部来源，无法确定就阻止改名。

`npm run test:idea:slots` 再加上 [泛型组件](../examples/idea-references/slots/components/Records.vue) 的 3 处 Kotlin 属性访问或键，以及 [TS 类型键](../examples/idea-references/slots/keys.ts) 的 4 处引用。示例使用仓内的 Vue 适配器和书架随附的 KVUE 0.0.2 归档。[BindingOrigins](../idea/src/BindingOrigins.kt) 根据 FIR 实际选中的操作与实参映射，追踪事件入参、插槽的 `cell.item` 和 `keyof T`。同一组件传入 Album 时保留独立来源。

| Book.title 的真实源码位置 | Kotlin | TS | JS | Vue | 合计 |
| --- | ---: | ---: | ---: | ---: | ---: |
| IDEA 查找用法 | 50 | 11 | 1 | 3 | 65 |
| 其中由 KMR 提供 | 45 | 11 | 1 | 3 | 60 |

另外 5 处由 Kotlin 插件直接处理。[IDEA 测试](../idea/test/SourceReferencesTest.kt) 逐一验证 63 个发起位置，还检查原生改名预览、未保存重索引、冲突、撤销和重做。预览与改名后的文件内容都要匹配。最后用 Kotlin 与 TS 检查改名后的工程。这里的测试覆盖单工程、单运行时中的属性改名。

### 编辑期间的失效

[TS 引用索引](../tool/idea-references.mjs) 缓存位置和导入链上的文档版本，不跨代保留 TS 的 Symbol。重导出链、循环和之前找不到的成员都会参与失效。改动全局声明、无法解析的导入或虚拟文档时扩大复查范围。未打开 TS 使用方时，Kotlin 草稿仍更新内存声明和引用，打开消费文件后才把最新版本交给编辑器的 TS 服务。

只有源码坐标可用的 npm 返回字段、SFC 参数、事件与插槽提供跳转。它们不会自动成为跨语言改名的写入目标。源码映射无效时退回可达的声明文件。

IDEA 2026.3 和 TypeScript 6 的本地记录中，`test:idea:live:module` 与 `test:idea:live:save` 各有 19 次字段和函数编辑。两组首次补全分别为 3904 和 5115 ms。后续补全中位数分别为 94 和 83 ms，诊断中位数为 332 和 340 ms。保存后核对 CLI 诊断。这些数字包含编辑器服务启动与调度，只反映这次样例运行。

### 按需启动 TS

纯投影工程已有 KLIB 快照、无本地声明头、预解析签名或额外 TS 根文件时，[推断服务](../tool/service.mjs)只写出快照并监听后续请求。JVM 命中时无需启动 TS Worker。首次缺失才启动，在同一会话按请求合并。取消一个订阅者不影响其他订阅者。最后一个订阅者离开后移除请求编号，迟到的响应不再交给客户端。已经进入 TS 的同步计算可以在原工作线程中完成。线程异常退出后重新创建检查器。

用 `node --test --test-concurrency=1 test/snapshots.test.mjs integration/inference-demand.test.mjs` 验证离线读取、并发、超时、取消、服务重启及 K2 编译期间临时发现的签名。需要用 TS 生成初始声明的工程仍然会预先启动 Worker。

## 边界

- Kotlin 2.5.0 的编辑器首次反向声明生成在现有 Kotlin/JS FIR 会话中调用 KMR 的 `FirSnapshots.capture`。临时文件只用于导入。Kotlin 2.4.21 以及缺少 FIR 声明的入口继续使用导出键。CLI 的 K2 适配类不会打入 IDEA 插件。
- Node 在现有 TS 6 Program 中提取声明部分和派生成员，IDEA 用官方 K2 验证实际调用目标，KMR 负责来源查询与编辑预检。原生 Kotlin 重构处理器执行写入和撤销。
- 函数摘要限于当前模块中可检查的顶层或局部 Kotlin 源码函数。递归、虚调用、任意跨函数副作用、复杂泛型变换、动态键和 KLIB 跨包调用尚无完整来源追踪。
- 对交给未知调度器的回调，保留捕获变量的可能来源，无法确定的读取不提供唯一跳转。不会猜测异步队列或协程恢复顺序。嵌套重复调用超过分析预算时，本次索引失效，避免使用残缺结果改名。
- 此实验不替换 TypeScript 类型求值、Kotlin/JS 后端、常驻编译服务或 Vite HMR。
