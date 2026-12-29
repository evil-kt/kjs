# Kotlin/JS 与 TypeScript 6 双向混编原型

一个 Node.js CLI 把同一项目里的 Kotlin、TypeScript 和 JavaScript 编译成相互引用的 ES 模块。可以从空的输出目录开始构建。示例中的 Kotlin `even` 和 TS `odd` 互相递归，Kotlin 还会调用 JS 的 `label`，并把一个 `User` 实例传给 TS 再取回来。

## 运行

使用 Node.js 22.14+ 和 npm。CLI 默认依次检查 `JAVA_HOME` 和 `PATH` 中的 Java，版本须达到 21。找不到合适的 Java 时自动准备托管 JRE。无需安装 Gradle、Maven 或全局 `tsc`。

```sh
npm ci
npm run demo
npm test
```

示例的预期输出如下。

```text
even(10) = true
odd(11) = true
describe(7) = odd
same User = true
profile = Ada #42
```

`npm run build:static` 只编译静态绑定示例。构建完成后可直接执行 `node example/dist/main.js`。奇偶函数用于演示递归，仅用小的非负整数测试。

TypeScript 固定为 6.0.3。Kotlin/JS 2.5.0 的编译器和标准库由 [kotlin.ts](src/kotlin.ts) 解析。构建器检查 `~/.cache/kjs/v1`，缺少的文件从 Maven Central 下载并校验 SHA-256。只有编译阶段需要 JVM。

## 看一次双向调用

1. [odd.ts](example/src/odd.ts) 从尚未生成的 `./parity.mjs` 引入 `even` 和 `User`。`ts.transpileDeclaration` 先提取跨语言接口，保留类型引用，去掉函数体。
2. [bindings.ts](src/bindings.ts) 遍历声明 AST，生成 Kotlin `external` 源文件。`KotlinUser` 是 `User` 的导入别名，转换时映射回 `demo.User`。
3. Kotlin/JS 将生成的声明与 [Parity.kt](example/src/Parity.kt) 一起编入同一个 KLIB，再通过 `-Xgenerate-dts` 链接出 `parity.mjs` 和 `parity.d.mts`。原型通过 Kotlin 源码进入 K2，未直接构造 FIR。
4. [build.ts](src/build.ts) 使用本轮生成的 `.d.mts` 执行完整的 TS 严格检查和 JS 检查，再生成 JS。它把最终声明再次转换为 Kotlin 签名，与第 2 步的结果核对。任意编译或签名检查失败都会中止发布，保留上次成功的 `dist/`。

可直接查看 `example/.kjs/generated/odd.ts.kt`。它的内容如下。

```kotlin
@file:JsModule("./odd.js")
package demo.ts

external fun odd(n: Double): Boolean
external fun echo(user: demo.User): demo.User
```

## 使用自己的项目

复制 [example](example/) 中的 `package.json`、`kjs.json`、`tsconfig.json` 和 `src/` 到一个新目录，在本仓库根目录执行 `npm run build:static -- /path/to/project`。`src/` 递归收集 `.kt`、`.ts`、`.mts`、`.js`、`.mjs` 文件。项目使用 `"type": "module"`。`tsconfig.json` 让编辑器在成功构建后找到 Kotlin 类型，CLI 使用固定的 NodeNext 编译选项。

```json
{
  "module": "parity",
  "kotlinPackage": "demo",
  "bindings": {
    "odd.ts": "demo.ts",
    "labels.js": "demo.labels",
    "profile.ts": "demo.profile"
  }
}
```

- `module` 是 Kotlin 输出文件的基本名，不能使用标准库名 `kotlin`。JS/TS 使用相对路径导入 `./parity.mjs`。Kotlin 给需要导出的类和函数添加 `@JsExport`。
- `kotlinPackage` 是供 JS/TS 回传的 Kotlin 类型所在的包。目前按单个包和同名导出解析，允许 TS 在导入时取别名。
- `bindings` 将相对于 `src/` 的跨语言接口文件映射到 Kotlin 包。只有列出的文件会提前提取声明。建议给边界函数明确写出参数类型和返回类型，JS 使用 [JSDoc 示例](example/src/labels.js)。其余 TS 文件正常进行类型推断。
- `dist/` 和 `.kjs/` 是构建器管理的输出目录。每次构建都全量编译。模块之间可以相互导入，避免在模块初始化时读取对方尚未初始化的变量。

## 高阶类型如何映射

[profile.ts](example/src/profile.ts) 和 [Fields.kt](example/src/Fields.kt) 展示了三种映射。运行 `npm run demo` 后，可以对照 `example/.kjs/generated/profile.ts.kt` 和 `profile.ts.keys.kt`。

| TS 声明 | Kotlin 可见类型 | 处理方式 |
| --- | --- | --- |
| `identity<T>(value: T): T` | `fun <T> identity(value: T): T` | 保留泛型参数和类型关系 |
| `Summary = Readonly<Pick<Profile, "id" \| "name">>` | `external interface Summary` | TS 先计算字段集，Kotlin 只暴露 `val id: Double` 和 `val name: String` |
| `Unwrap<Promise<Summary["id"]>>` | `Double` | TS 求解条件类型、`infer` 和索引访问，生成最终标量类型 |
| `read<K extends keyof Summary>(row: Summary, field: K): Summary[K]` | `fun <V> read(row: Summary, field: SummaryKey<V>): V` | 用键的泛型参数记录对应字段的值类型 |

```kotlin
val row = summary()
val name: String = read(row, SummaryKey.name)
val id: Double = read(row, SummaryKey.id)
```

`SummaryKey<T>` 是构造器私有的 Kotlin 值类。生成的伴生对象只提供 `name` 和 `id` 两个键。`SummaryKey.active`、`read(row, "name")` 和把 `read(row, SummaryKey.id)` 赋给 `String` 均会导致 Kotlin 编译失败。键传给 JS 时是原生字符串。Kotlin 2.5.0 会提示外部声明中的值类仍属实验功能，示例会在运行时检查键的表示。

[projection.ts](src/projection.ts) 按需创建内存中的 TS 程序。当前只对不含导入的独立声明文件求值，避免在 Kotlin 模块尚未生成时把缺失类型当成 `any`。引用 Kotlin 类的普通声明仍走符号映射。若同一文件需要两种处理，可把计算类型及相关函数放到独立的 TS 接口文件。

当前可计算的记录必须有有限、非空的必填字段，字段类型限于 `string`、`number`、`boolean` 和它们与 `null` 的联合。计算后的记录统一提供只读视图。带键的读取函数需要一个固定的具名记录、一个必填键参数和对应的索引返回类型。

## 尚未覆盖的类型

- 对 `get<T, K extends keyof T>`，要同时保留接收者类型和字段值类型。后续可为已知记录生成 `Key<Owner, Value>`，再给读取函数传入同一个 `Owner` 类型参数。任意结构类型的键集仍需调用点信息。
- 对 `Partial<T>`，属性缺失、显式 `undefined` 和 `null` 的运行时语义可能不同。原型拒绝这些可选字段。可省略的函数参数仍使用 `definedExternally`。
- 对字面量联合、可辨识联合和依赖未确定类型参数的条件类型，需要限制可传入的值，或生成在运行时检查判别字段的适配函数。目前会拒绝无法精确表达的跨语言签名。

## 独立实验 · FIR 结构类型

[FIR 结构类型实验](experiments/fir-types/README.md)验证原版 K2 上的 `jsinfer`、类型属性和会话内符号。用 `node experiments/fir-types/run.mjs --matrix` 运行结构赋值、泛型、成员查找、可空合并、KLIB 和 JS 链接对照。CLI 和 IDEA 都直接使用原版 K2。

[独立编译器与原版 K2](docs/stock-compiler.md)复用 IDEA 的 FIR 自有符号和作用域。执行 `npm run test:store:stock` 对照 `native-store` 的 Kotlin 类型检查、业务 JS、TS 声明、KLIB 投影、JVM 类加载来源和 Vite 增量更新。

[IDEA 双 npm 包实验](experiments/fir-types/idea/README.md)用 `npm run idea:fir-klib` 启动隔离的交互工程。`npm run test:idea:fir-klib` 在全新安装中移开 TS 声明，检查 18 处补全、结构赋值、判空和诊断。日常 IDEA 安装保持不变。

## 独立实验 · 在 Kotlin K2 前端按调用点推断

执行 `npm run demo:fir`。这个实验与默认构建分开，使用 Kotlin 2.5.0 的内部 FIR 扩展 API。

[Api.kt](experiments/fir/Api.kt) 只声明了 `external fun field(key: String): dynamic`。[Usage.kt](experiments/fir/Usage.kt) 可以直接调用 `field("name").uppercase()` 和 `field("id").toInt()`。

1. [run.mjs](experiments/fir/run.mjs) 让 TypeScript 6 Language Service 在 [api.ts](experiments/fir/api.ts) 的内存副本里补全 `field("")`，对每个候选生成一次类型查询。查询没有传入期望返回类型，也不会运行。这个例子得到 `id → Double`、`name → String`、`active → Boolean`。
2. [ProjectionPlugin.kt](experiments/fir/ProjectionPlugin.kt) 的 `FirFunctionCallRefinementExtension` 在调用解析时提供具体返回类型，并保留原始 JS 函数引用。`FirAdditionalCheckersExtension` 拦截无效键和无法静态确定的键。插件只参与前端，后端沿用 Kotlin/JS 的正常链接流程。
3. 脚本检查运行结果 `ADA42`、导出的 `view(): string` 和四条[预期的错误](experiments/fir/invalid.kt.txt)。末尾出现这些诊断且命令以 0 退出表示验证通过。

保留推断结果会影响生成的代码。例如，Kotlin 会把 `String.uppercase()` 解析到标准库方法。完全按 `dynamic` 处理时，JS 会直接尝试调用不存在的 `.uppercase()`。

本实验限于一个具名函数的直接调用、有限的字符串字面量键、三种基本返回类型。候选列表用来演示语言服务，尚未接入 IntelliJ 的补全界面。实际 IDE 集成需要按项目维护可更新的类型快照，按源码版本失效，并针对 IDE 内置的 Kotlin 版本适配前端插件。

## IDEA 实验 · FIR 调用 TypeScript 6 做类型推断

[使用说明与测试方法](experiments/query/README.md) · [示例 Kotlin](experiments/query/demo/src/Query.kt) · [TypeScript 数据库](experiments/query/db.ts)

在仓库根目录运行 `npm run idea:query`，用隔离的 IDEA 2026.3 实例打开示例。运行 `npm run test:idea` 执行实际编辑器补全和高亮测试。运行 `npm run demo:query` 检查命令行类型推断与 Node 运行结果。

K2 向常驻的 TypeScript 工作线程发送函数名和实参信息，由 TS 对虚拟调用推断返回类型。原来的 `query`、重载函数 `convert`、条件类型函数 `inspect` 和模板字面量函数 `signals` 共用这一条路径。例如 `signals("save")` 补全 `offSave` 和 `onSave`，改成 `signals("archive")` 后立即重新计算。IDEA 插件需要配套工作线程。当前支持一个本地 TS 入口和 [npm 配置](experiments/query/npm.json) 指定的具名函数，修改声明后需重启实验。

在 `select("users", arrayOf("id", "name")) { row -> row.name }` 中，TS 先推断 Lambda 的参数，K2 解析回调后把返回值交给 TS，最终得到 `Array<String>`。编辑器能补全对象属性和方法。更多示例见 [callbackLabels 和 memberAndNpm](experiments/query/demo/src/Query.kt)。

## KVUE 组件实验

见 [KVUE 运行说明](experiments/kvue/README.md) 和 [Directory.kt](experiments/kvue/src/Directory.kt)。可以用 `npm run demo:kvue` 生成组件并检查 Vue SSR，再运行 `npm run preview:kvue` 查看交互页面。`npm run idea:kvue` 启动隔离的 IDEA 实例，`npm run test:idea:kvue` 验证组件中的补全和高亮。

## 默认静态构建的支持范围与排错

支持具名导出函数、同文件简单接口的必填字段、`number` → `Double`、`string`、`boolean`、`void`、`T | null`、数组、回调、可选参数、`Promise<T>` 和来自当前 Kotlin 模块的具名类型。普通函数可用无约束泛型。暂不支持任意泛型约束、任意联合类型、重导出、默认导出或自动转换 npm 类型。遇到无法映射的声明会报告错误。静态绑定实验不加载编译器插件，尚未集成 TypeScript 7、增量编译和打包器。

- `TS9007` 表示单文件声明提取无法确定函数返回类型。给跨语言函数补上返回类型，例如 `odd(n: number): boolean`。
- 修改 `main.ts`，把 `even(10)` 换成 `even("10")`，完整 TS 检查会报 `TS2345`。在 `Parity.kt` 中调用 `odd("10")` 则由 Kotlin 编译器报错。
- [集成测试](test/build.test.mjs) 在临时目录验证以上两侧的类型检查、0 到 100 的互递归、对象身份、失败后恢复和再次构建。
