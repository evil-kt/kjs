# 让 TypeScript 6 推断 Kotlin 调用

`query` 是这个实验最早的例子。现在 FIR 只识别绑定模块和位置参数，函数的重载、泛型、条件类型、索引访问和映射类型由 TypeScript 编译器求解。新函数无需增加 Kotlin 插件分支。

## 运行

请在仓库根目录安装依赖并执行以下命令。需要 Node.js 22.14+ 和 JDK 17+。IDEA 测试使用 2026.3（构建 263.7307.200）自带的 JBR 25。macOS 默认路径是 `~/Applications/IntelliJ IDEA.app/Contents`，其它位置请设置 `IDEA_HOME`。通讯依赖本机 Unix 套接字。

| 命令 | 效果 |
| --- | --- |
| `npm run idea:query` | 启动 TS 服务和隔离的 IntelliJ IDEA 开发实例，加载插件并打开 [demo](demo/) |
| `npm run test:idea` | 在 IDEA Kotlin/JS 测试项目中执行实际的补全及错误高亮 |
| `npm run demo:query` | 编译 K2 插件和 JS，执行 Node 正例并编译错误样例 |
| `npm run query:generate` | 仅更新 [QueryApi.kt](demo/src/QueryApi.kt) 的函数入口声明 |
| `npm test` | 运行通用推断单测和原有的双向混编回归测试 |

`idea:query` 和 `test:idea` 使用 [kjs 的正式启动器](../../tool/idea-launch.mjs)。`idea/` 子目录仅保留早期 Gradle 试验记录。

## 在编辑器中尝试

打开 [src/Query.kt](demo/src/Query.kt)，在相应变量声明之后输入 `变量名.`。直接修改调用参数，保持同一份未保存的编辑器文档。

| 调用 | 补全或推断 | 改动后的效果 |
| --- | --- | --- |
| `query("users", arrayOf("id", "name"))[0]` | `id: Double`、`name: String` | `email` 报未解析引用。选 `active` 和 `email` 后补全随之变化 |
| `select("users", arrayOf("id", "name")) { user -> user.name }` | `user` 只有所选两列，结果为 `Array<String>` | 改为 `user.id`，结果为 `Array<Double>` |
| `formatter("!").wrap("title", "Ada")` | `title: String` | 调用保留原 JS 接收者和方法泛型 |
| `unref(ref("Ada"))` | `String` | 直接使用本地 npm Vue 的声明 |
| `signals("save")` | `onSave`、`offSave` | 把字面量换成 `"archive"`，候选变成 `onArchive`、`offArchive` |
| `inspect(input)`，`input: String` | `size`、`text` | 传 `4.0` 后只保留 `amount` |
| `named("fromKotlin", size)` | 含 `fromKotlin` 的对象 | 字段名来自 Kotlin 字面量。将结果交给 `pick` 可继续做索引访问 |
| `convert(input)` | 根据重载返回 `Double` 或 `String` | 传 `true` 触发 TS2769 |

在 [db.ts](db.ts) 中增加具名导出后运行 `npm run idea:query`，将在独立副本中打开工程。在 Kotlin 中从 `dev.kjs.tables` 导入。保存 TS 会触发同步，编辑 Kotlin 调用无需重启。

## 一次调用经过哪些步骤

1. [generate.mjs](generate.mjs) 用 TS 6 编译输入文件，取出声明和运行时 JS。Kotlin 只生成具名函数入口和位置参数数量，返回值暂为 `dynamic`。没有预生成数据库字段或结果类型。
2. [声明预处理](../../tool/type-ir.mjs)生成带版本的类型表达式与固定结果。K2 在 [QueryRegistrar.kt](../../compiler/fir/QueryRegistrar.kt) 中捕获调用，用参数和字面量实例化声明。例如 `query` 使用有限键集、`Database[T]` 和 `Pick`。
3. [JVM 求值器](../../compiler/fir/TypeOperations.kt)无法确定时，默认通过私有 Unix 套接字向[工作线程](../../tool/service.mjs)请求 TS Checker 求解。虚拟 TS 调用只做分析。诊断按参数和元素路径定位到 Kotlin 源码。
4. [TsView](../../compiler/fir/TsView.kt) 在共享类型上记录结构标识和读写能力。[ProjectCompletion](../../idea/src/ProjectCompletion.kt) 从当前接收者取得候选。
5. [IR 扩展](../../compiler/fir/LowerJsMembers.kt)在写入 KLIB 前将访问转换为 JS 操作，整个过程只需一次 Kotlin 前端编译。

## Lambda、方法与 npm

Lambda 输入先从已确定的实参推导。K2 只修改本次调用的候选参数，保留自由返回类型变量。解析完 Kotlin Lambda 后，再用真实函数类型得到最终返回类型。简单回调两步都可在 JVM 完成，复杂重载使用 TS 的 `getContextualType`。Kotlin 在 Lambda 内出错时可能同时报告无法推断泛型结果。

对象方法按接收者和方法名查询。对于方法和带独有 symbol 的类型，工作线程保留了可供检查器重新推断的原始表达式。这样调用 `unref` 时仍可识别 Vue 的 Ref 品牌，实际 JS 调用也保留 `this`。symbol 属性本身不暴露到 Kotlin。

要接入 npm 包，先在当前项目安装依赖，再编辑 [npm.json](npm.json)。外层键是 Kotlin 包别名，`package` 是包名，`exports` 列出需要的具名函数。重新启动实验后，生成器按 TypeScript Bundler 规则解析类型并生成 `@file:JsModule`，Kotlin 从 `dev.kjs.npm.<别名>` 导入函数。示例可见 [Npm_vue.kt](demo/src/Npm_vue.kt)。[KVUE 桥接示例](../kvue/README.md) 同时使用这三项能力。

## 当前限制

- 这是独立实验。`npm run build:static` 保留原有静态绑定路径。当前一个工作线程处理一个本地 TS 入口及配置的 npm 包。保留 `dev.kjs.tables` 和 `dev.kjs.npm` 两个命名空间。
- 支持具名函数的位置参数、字面量、数组、已投影的记录、常见的可选与剩余参数、成员方法和顶层回调。普通 `String` 变量按 `string` 传入。可选回调及含多层泛型的重载仍有限制。
- 支持可选属性、有限联合与延迟对象。开放索引和不能安全投影的结果仍可能报错。`any`、`unknown`、`never` 分别对应 `dynamic`、`Any?` 和 `Nothing`。
- 对首次未命中的调用，FIR 同步等待本地服务。两端按本次启动的调用数据缓存结果。读取有两秒超时。此实验使用内部 FIR 接口，包括接收者作用域和类型属性，需要适配 IDE 和编译器版本。
