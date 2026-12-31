# KJS 的 KMR JavaScript 后端

`kmr-k2` 分支提供一个可选的 Kotlin → ES Module 编译器。KMR 负责在内存中生成 `IrModuleFragment`，KJS 用 Common Kotlin 将绑定后的声明、符号与表达式转换为 JavaScript。默认的 KJS 编译和 Vite、IDEA 流程保持原样。

## 自举范围

`npm run bootstrap:kmr` 构建种子和三代编译器。每一代重编译 `src/commonMain/kotlin` 下的全部后端、KMR 的 615 份解析器和 Raw FIR 源码（含 26 份解析器源码）、KMR 的 `KlibArchive.kt`、`Library.kt` 和 `CommonHeaders.kt`，以及负责导出的 `SupportApi.kt`。这些 Kotlin 源码随 JS 发行包提供。

- 第 0 代由官方 Kotlin 2.5.0 构建，包括 Wasm 种子编译器、独立的 JetBrains Syntax API 适配库和一个供各代使用的 KMR/JS 库。
- 第 1 代由 Wasm 种子从源码生成 `backend.mjs`、`support.mjs` 和 `parser.mjs`。三个模块分别负责发射 JS、读取 KLIB 和生成标准库声明、解析 Kotlin 源码并构建 Raw FIR。`parse.mjs` 通过语法元素 ID、标记索引和 UTF-16 偏移将生成的语法树交给 Raw FIR。
- 第 2、3 代分别由上一代在 Node.js 下从相同源码重建。验证器关闭 Wasm 和子进程，只允许读取本代目录。三代的编译结果和包内每个文件都须逐字节一致。它还会变更乘法发射、KLIB 平台检查、标准库声明和解析入口，检查生成代码或诊断是否相应变化。
- `parser.mjs` 可独立生成 Raw FIR。源码到 IR 的路径在语法树处连接到 `kmr/` 下由官方 Kotlin/JS 构建的库。这个库仍会从树构建自己的 FIR 对象并运行 Resolve 和 FIR2IR。完整自举还要求从这些 Kotlin 源文件重建前端，并用重建后的编译器再次编译自己。`npm run test:kmr-frontend` 单独检查当前源码编译进度。

## 使用独立编译器

解压 `kjs-kmr-js.zip`，在解压目录用 Node.js 运行，无需 JVM、Wasm 或 npm 依赖。以下操作会从包内 Kotlin 源码还原三个生成模块。测试环境为 Node.js 23.11。

```sh
node --no-expose-wasm rebuild.mjs backend > next-backend.mjs
node --no-expose-wasm rebuild.mjs support > next-support.mjs
node --no-expose-wasm rebuild.mjs parser > next-parser.mjs
cmp parser.mjs next-parser.mjs
cmp backend.mjs next-backend.mjs
cmp support.mjs next-support.mjs
```

含完整 Raw FIR 的发行包还可以直接输出 FIR。

```sh
echo 'fun answer() = 42' > Answer.kt
node --no-expose-wasm dump-raw-fir.mjs Answer.kt
```

编译普通工程时可使用下方命令。`kjs-kmr-wasm.zip` 也提供相同的命令行，需要支持 Wasm GC 的 Node.js。

```sh
printf '%s\n' 'fun main() { println(6 * 7) }' > Main.kt
node kjs-kmr-cli.mjs --check Main.kt
node kjs-kmr-cli.mjs --main -o answer.mjs Main.kt
node answer.mjs
```

`--check` 运行至后端验证，成功时不写产物。直接传入若干 `.kt` 文件会把整个模块的 JavaScript 写入标准输出。用 `-o file.mjs` 保存结果，`--main` 在模块初始化后调用唯一的入口。编译失败时进程返回非零状态，并保留已有产物。

也可以传入工程目录。读取 `kotlin.json` 的 `name`、`include`、`exclude`、`compiler.main`、`compiler.moduleKind` 和 `output.type`。工程默认为 `src/**/*.kt`，未提供配置的目录递归读取 Kotlin 文件。默认输出位置是 `.kjs/kmr/<name>.mjs`。这里只处理一个源码模块。宿主需提前提供生成源码、外部声明和 JS 实现。Node.js 23 的 `globSync` 可能打印实验性 API 提示。

归档附带 Kotlin/JS 2.5.0 标准库的清单和声明元数据。显式传入 `--klib` 时使用指定的完整依赖集，可重复此选项。KLIB 用于解析签名。目前可执行实现由本后端运行时、同模块源码或显式的 JS 外部绑定提供。使用 `@file:JsModule("./platform.mjs")` 时，对应路径相对于生成的模块。

## 在工作树构建

KJS 以 `kmr-ir-common.zip` 作为前端输入。它包含 KMR 的解析器、Raw FIR、Resolve、FIR2IR 和 IR 树。独立的 `frontend` 模块将这些类与 KJS 的 JVM 编译器插件隔离。已有的 `vendor/kmr` 继续用于 CLI 和 IDEA 的共享模型。

开发构建使用 JDK 21、Kotlin 2.5.0 和 KMR 的 Gradle wrapper。从 KJS 根目录执行以下命令。默认 KMR 工作树位于相邻的 `../kmr`，本地源码包括尚未提交的 KMR 修改。

```sh
export KMR_HOME="$(cd ../kmr && pwd)"
npm ci --ignore-scripts
npm run bootstrap:kmr
node --no-expose-wasm bin/kjs.mjs check --backend=kmr-js examples/kmr-esm
node --no-expose-wasm bin/kjs.mjs compile --backend=kmr-js examples/kmr-esm
node examples/kmr-esm/.kjs/kmr/kmr-example.mjs
# user=KMR score=42
```

`npm run bootstrap:kmr` 将通过验证的发行包写入 `compiler/kmr/build/distributions/kjs-kmr-js.zip`。各代源码、元数据、固定前端依赖和生成模块的 SHA-256 见 `compiler/kmr/build/bootstrap-js.json`。

构建时用 Git 在解压目录应用 `frontend/` 下的补丁。`stdlib.patch` 维护声明来源，`symbols.patch` 处理导入，`resolve.patch` 和 `fir2ir.patch` 处理类型与 IR 转换。JS 端以 `simpleName` 代替不支持的 JVM 插件键 `qualifiedName`，同名插件键可能冲突。KLIB 读取器的原始源码用于自编译，桥接库中的构造器改为 `internal`，用于接收已解码的包。

只需 Wasm 版本时可选 `--backend=kmr`。`npm run build:kmr` 先构建 KMR 的 `:commonSourcesZip`，再生成 `compiler/kmr/build/distributions/kjs-kmr-wasm.zip`。本地依赖齐备时可设置 `KJS_OFFLINE=1`。已有独立源码包时，设置 `KMR_IR_SOURCES` 为绝对路径即可跳过前端源码打包。没有 KMR 检出目录时需要本机 Gradle，可用 `GRADLE` 指定可执行文件。实验性编译器单独打包，不随默认 npm 包发布。

## 内存入口

```kotlin
import dev.kjs.kmr.compileToEsm
import dev.kjs.kmr.emitEsm
import org.jetbrains.kotlin.ir.declarations.IrModuleFragment

fun fromSources(): String =
    compileToEsm(mapOf("Main.kt" to "fun answer() = 42"))

fun fromResolvedModule(module: IrModuleFragment): String =
    emitEsm(module)
```

使用 KMR 的 IR 类型。后端按符号身份分配绑定名，每次调用的状态独立。单一公共顶层名字可直接作为 ES 导出。重名顶层导出带包名和序号；不承诺跨版本 ABI 稳定。常用集合由数组、Map 和 Set 表示，`Long` 使用 BigInt。生成代码只包含所引用的运行时辅助函数及其依赖。

## 验证

```sh
npm ci --ignore-scripts
npm run test:kmr-backend
"$KMR_HOME/gradlew" -p compiler/kmr compileCommonMainKotlinMetadata jvmTest wasmJsNodeTest --max-workers=2
"$KMR_HOME/gradlew" -p "$KMR_HOME" kmrSourcesZip
npm run test:kmr-fragments
npm run bootstrap:kmr
npm run test:kmr-js
npm run test:kmr-parser
npm run test:kmr-raw-fir
npm run test:kmr-frontend
```

- `test:kmr-backend` 从源码构建发布 ZIP，验证 CLI、跨文件调用、命名实参求值顺序、委托、动态调用和失败时的输出保护，并在临时目录解压运行。另将实际的 `Numbers.kt` 和 `Literals.kt` 连同测试入口编译为 JS，用生成的代码发射第二个可执行模块，验证 32 位溢出和 UTF-16 转义。
- `test:kmr-fragments` 从 KMR 的模块清单计算依赖，逐个编译、导入和调用 12 个无需 actual 的发布单元，再合编去重的 29 个文件，重复全部行为检查。可用 `KMR_LIBRARY_SOURCES` 指定 `kmr-sources-*.zip`。输出与摘要保存在 `compiler/kmr/build/verification/`。
- `test:kmr-js` 核对 KLIB 读取结果、标准库生成、CLI 行为和 12 个发布单元的执行结果，同时逐份对照 Wasm 版与 JS 版生成的程序。
- `test:kmr-parser` 逐个对照原始 KMR 源码和附加样例在 Wasm 种子与自编译 JS 解析器中的节点索引、类型、范围、子节点和诊断。
- `test:kmr-raw-fir` 逐文件比较 Raw FIR 的完整遍历输出。JS 子进程只能读取生成的 `parser.mjs` 和单独的 `syntax/` 运行库，父进程负责传入源码并和 Wasm 种子做对照。结果写入 `compiler/kmr/build/raw-fir-comparison.json`。
- `test:kmr-frontend` 读取 `kmr-ir-common.zip`，单独验证名称与类标识符、解析器和整个前端。名称模块会执行 `Name`、`ClassId` 和标准库类标识符的行为检查。只提供外部依赖的声明元数据，排除前端自身的 KLIB。报告位于 `compiler/kmr/build/frontend-self/results.json`。`frontend` 代表尚未得到完整 IR，`backend` 代表已通过 IR 验证但发射 JS 失败，`emitted` 代表成功生成 JS，`executed` 代表通过运行检查，`self-compiled` 代表解析器重编译后内容一致，并通过有效、无效输入的基本检查。工作树构建自动打包 Raw FIR 和 Resolve 闭包。使用外部文件时，`KMR_IR_SOURCES`、`KMR_RAW_FIR_SOURCES` 和 `KMR_RESOLVE_SOURCES` 分别指定三个同版本源码包。只传 `KMR_IR_SOURCES` 时只自编译解析器子集，发行包没有 Raw FIR 命令行。任一组失败都会返回非零状态。此检查仍在推进。
- 默认 KJS 测试保持独立。构建原 CLI 后，资源紧张时可使用 `node --test --test-concurrency=1 test/*.test.mjs`。

## 边界

这是供自举实验使用的后端。支持验证集中的函数、类与继承、接口与 SAM、枚举、数据类、属性、分支、循环、闭包、部分异常处理、访问器、标准库和序列构造。运行时覆盖范围有限，数值边界、可空类型、集合、异常和反射行为仍有差异。缺少通用协程状态机、任意 KLIB 函数体链接、完整 Kotlin/JS ABI、TypeScript 推断、增量编译、源码映射和 Vue 插件处理。遇到不支持的节点或无法链接的符号时应先检查编译诊断。

前端源码能生成 JavaScript 后，还需要验证这些模块能独立运行并重建下一代。后端的三代一致性只覆盖已经参与重编译的模块。
