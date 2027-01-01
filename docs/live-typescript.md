# IDEA 中的 Kotlin 实时导出

kjs 在 IDEA 2026.3 的 K2 分析会话里读取**还没有保存**的 Kotlin 声明。打开同一工程中的 TypeScript 文件，编辑器可以直接补全新增的导出，检查参数、返回类型和可写性，标出已删除的成员。无需启动 Vite。

启用 kjs 默认导出后，可在 `Book.kt` 顶层添加 `fun labels() = mutableSetOf("kotlin")`，在 TS 中调用 `labels().add("typescript")`。把 Kotlin 工厂改成 `setOf`，TS 会立即提示 `ReadonlySet<string>` 没有 `add`。`mutableMapOf` 与 `mapOf` 的切换同样影响 `set`。这些推断基于 FIR 中的原生存储标记。显式声明为任意 Kotlin 接口时保留保守的导出规则。

## 试用 Book

在仓库根目录运行 `npm run idea:references`。也可以执行 `npm run pack:references`，将 `release/idea-references-starter.tar.gz` 解压到独立目录，在示例中执行 `npm ci` 和 `npm run idea`。需要启用 JavaScript 与 Kotlin 插件，使用 TypeScript 6。请通过 kjs 启动匹配的 IDEA 实例。

1. 等待首次导入完成。在相邻编辑区打开 [Book.kt](../examples/idea-references/src/Book.kt) 和 [catalog.ts](../examples/idea-references/src/catalog.ts)。后者已从 `./Book.kt` 导入 `Book` 并创建了变量 `book`。
2. 在 `Book` 类体中添加 `val edition get() = title.uppercase()`，在文件顶层添加 `fun latestEdition(book: Book) = book.edition`。两个声明都没有显式标注返回类型。
3. 在 `catalog.ts` 里试用下面的代码。`book.` 的候选会包含 `edition`，模块也会出现 `latestEdition`。将 Kotlin 表达式改成 `val edition get() = pages`，两个赋值都会报告数字不能赋给字符串。把两处 Kotlin 新声明删除，TS 会报找不到成员。整个过程无需保存、构建或手工同步。

```typescript
import * as books from "./Book.kt"

const field: string = book.edition
const byFunction: string = books.latestEdition(book)
```

本例也支持 `import * as books from "virtual:kotlin"`。在 TS 端对新增的 `edition` 或 `latestEdition` 执行 **Go to Declaration**，可以跳到仍未保存的 `Book.kt`。IDEA 有自动保存机制。想观察纯内存更新，可以在同一窗口分栏编辑，或运行下文的隔离测试。

## 更新链路

1. 项目首次同步仍执行已有的反向声明生成流程。[导入程序](../tool/idea.mjs)把成功编译的声明写到 `.kjs-idea`，用 TS AST 记录声明的名称、种类、UTF-16 区间和摘要。按文件模式会为已有、尚无导出的 Kotlin 文件准备空声明入口，使其第一个草稿导出也有稳定路径。空入口只属于 IDEA 工程模型。
2. [文档监听器](../idea/src/ProjectSync.kt)接收 Kotlin 文档事件。[更新任务](../idea/src/LiveDeclarations.kt)合并一帧内的输入，仅提交 IDEA 内部的 PSI 文档版本。磁盘上的 Kotlin 文件不变。原生行内重命名还在使用临时标识符时，等待重构结束。
3. [依赖索引](../idea/src/LiveExports.kt)按类头、成员、顶层声明和引用名估计影响范围。私有辅助函数也参与传播。例如 `summary(book) = book.caption` 随 `caption` 的类型变化重新求值，新增无关的 `edition` 不会让它失效。名字相同的候选有时会多分析，最终类型由 K2 判定。
4. [FIR 导出器](../idea/src/FirExports.kt)通过 Kotlin Analysis API 的 `analyze` 和声明符号的 `returnType` 读取实时类型。在读操作结束前转成普通数据。没有精确映射的导出保留最后有效的签名并提示问题。其他已确认的删除仍可发布。
5. [增量合并](../idea/src/LiveAnalysis.kt)保留编译器生成的其他声明、类型辅助项和元数据。[IDEA 文档层](../idea/src/LiveDocuments.kt)只更新内存中的生成文档。它不加入用户未保存文件列表，不进入普通撤销栈。撤销 Kotlin 编辑时，下一版声明会随之恢复。
6. [TS 6 适配器](../idea/src/IdeaTypeScript.kt)向 IDEA 的 TypeScript 服务登记文档，按文档版本提交内容，通知打开的使用方重新检查。[跨语言引用服务](../tool/idea-references.mjs)使用同一份快照追踪属性与函数。已确认依赖没有变化的 ES 模块可以复用上次的引用结果。
7. 每次发布都校验工程和编辑版本。保存后，已有的项目同步流程接管磁盘结果。如果重新同步期间又发生编辑，新会话会重新读取尚未保存的内容。

普通的属性与函数编辑不运行 KSP、KLIB 生成、JS IR 或 Vite。新增外部 import、修改工程配置、在文件系统中新建或迁移源码等可能需要重新同步。IDEA 以外的 `tsc`、运行中的开发服务器和产物目录只看已保存的版本。

### 首次打开与 TS 服务重启

在 `Book.kt` 中新增 `edition` 时，如果还没有打开使用它的脚本，kjs 先更新 IDEA 的内存声明和引用索引，保留待发送的版本。此时不会为这次编辑启动 TS 服务。内存声明与磁盘内容不同时，插件保留对应的 PSI 语法树，避免从磁盘索引读取旧字段。

打开使用方时，插件提前送出已生成的声明，省去一次重新分析 Kotlin 的过程。打开动作结束时再次检查是否有新草稿。IDEA 如果更换 TS 服务会话，插件会检查打开的使用方，向新会话重新登记缺失或过期的草稿。重放、正常编辑和切换工程模型共用同一把锁，不要求用户再敲一次键或保存。

## 范围与限制

- [协程和 Promise](coroutines.md)支持未保存地增删 `suspend`、调整回调参数和返回字段。FIR 读取已解析的 `TsView`，TypeScript 插件在内存中解析顶层 `@JsSignature` 的原始签名，按实际导出名补齐 Promise。未解析的成员和递归大对象保留最近一次有效声明。

- 首次同步通过已有 JS 或 TS 等消费文件中的 `virtual:kotlin` 或 `.kt` 导入识别需要反向声明的模块。模块须开启声明生成。使用与[示例 tsconfig](../examples/idea-references/tsconfig.json)一致的解析路径。`virtual:kotlin` 通过 `paths` 选中 `.kjs-idea/<模块名>.d.mts`。直接导入 `./Book.kt` 需要 `-Xir-per-file`、`allowArbitraryExtensions` 和 `rootDirs` 中的 `.kjs-idea/kt`。若把 `.kjs/dev` 或 `.kjs/current` 放在前面，TS 可能命中另一份已保存声明。
- 默认只跟踪同一环境里暴露给 JS 的导出。覆盖普通类与 data class 的主构造器、公开实例属性、计算属性、方法、顶层属性与函数，支持简单的 `@JsName`、只读与可写、参数默认值、常用标量、可空类型、数组、泛型与函数类型。顶层 Kotlin 属性沿用 Kotlin/JS 的 `get()` 和 `set(...)` 接口。
- 当前保守处理继承、复杂泛型约束、嵌套类、次构造器和无法直接重建的 `jsinfer`、外部类型等签名。现有正式编译结果仍可用。更改这类签名或新增工程外部依赖时可能需要保存并使用 **Tools → Sync kjs Project**。
- 语法没有写完时保留上次可用声明。上游删除导致某个依赖的推断失败时，仅保留该签名。修复后自动恢复。同步较慢或服务不可用时，编辑器会提供状态和恢复入口。

## 核对

| 运行命令 | 覆盖范围 |
| --- | --- |
| `npm run test:idea:live` | 真实 TS 补全、诊断、引用、跨文件推断、未保存首个导出、快速输入及错误恢复 |
| `npm run test:idea:live:module` | 单模块 `virtual:kotlin`，先改 Kotlin 再打开 TS。检查延迟启动、首次补全与诊断、新增及删除导出、强制重启后恢复未保存声明 |
| `KJS_LIVE_DIAGNOSTICS_FIRST=1 npm run test:idea:live:module` | 同一用例先请求诊断，再发起首次补全。两种顺序都直接断言首次结果 |
| `npm run test:idea:live:save` | 完成全部未保存断言后在独立测试副本中保存一次，重新同步并继续编辑 |
| `npm run bench:idea:live -- 8` | [延迟与测量方法](../benchmarks/idea-live/README.md)，包含不发起手动检查的自动标红对照 |
| `npm run test:idea:references` | 原生重命名、撤销和多语言引用回归 |

[隔离测试程序](../idea/live-test/src/ShelfStarter.kt)调用 IDEA 的 TS 补全贡献者和语言服务，并读取编辑器的实际错误标记。每轮都核对磁盘上的 Kotlin、TS 及导出声明，检查工程代次和推断会话，验证未启动 Vite。
