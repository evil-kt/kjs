# KMR 符号接入实验

这个分支使用单运行时的 KMR 分析快照。kjs 从 Maven Local 取构件，仅在**开发、制包**时需要 KMR 工作树。使用生成的 npm 包和 IDEA 插件无需安装 Gradle、Maven 或 KMR 插件。

## 本地复验

KMR 使用 `experiment/kjs-0.0.8` 工作树，kjs 使用 `experiment/kmr-0.0.8`。以下命令假定两个目录相邻。准备 JDK 21、Node.js 24 和 IntelliJ IDEA 2026.3。

```sh
# 在 kjs 目录
(cd ../kmr-kjs && ./gradlew build publishToMavenLocal)
npm ci --ignore-scripts
npm run build:cli
node --test test/idea-references.test.mjs integration/kmr-projections.test.mjs
npm run test:idea:references
npm run test:idea:kmr
npm run test:idea:flow
npm run test:idea:calls
npm run test:idea:higher
```

[制包脚本](../scripts/prepare-kmr.mjs)读取 `com.evil-kt.kmr` 的 `kmr-type`、`kmr-compiler`、`kmr-ide` 和 `kmr-k2`。版本固定为 `0.1.0-kjs.4-SNAPSHOT`，仓库目录默认为 `~/.m2/repository`，可通过 `KJS_MAVEN_LOCAL` 指定。修改 KMR 后先重新发布到本地。快照尚未发布到公共仓库。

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

## 边界

- Kotlin 2.5.0 的编辑器首次反向声明生成在现有 Kotlin/JS FIR 会话中调用 KMR 的 `FirSnapshots.capture`。临时文件只用于导入。Kotlin 2.4.21 以及缺少 FIR 声明的入口继续使用导出键。CLI 的 K2 适配类不会打入 IDEA 插件。
- Node 在现有 TS 6 Program 中提取声明部分和派生成员，IDEA 用官方 K2 验证实际调用目标，KMR 负责来源查询与编辑预检。原生 Kotlin 重构处理器执行写入和撤销。
- 函数摘要限于当前模块中可检查的顶层或局部 Kotlin 源码函数。递归、虚调用、任意跨函数副作用、复杂泛型变换、动态键和 KLIB 跨包调用尚无完整来源追踪。
- 对交给未知调度器的回调，保留捕获变量的可能来源，无法确定的读取不提供唯一跳转。不会猜测异步队列或协程恢复顺序。嵌套重复调用超过分析预算时，本次索引失效，避免使用残缺结果改名。
- 此实验不替换 TypeScript 类型求值、Kotlin/JS 后端、常驻编译服务或 Vite HMR。
