# KJS 的 KMR JavaScript 后端

`kmr-k2` 分支提供一个可选的 Kotlin → ES Module 编译器。KMR 负责在内存中生成 `IrModuleFragment`，KJS 用 Common Kotlin 将绑定后的声明、符号与表达式转换为 JavaScript。默认的 KJS 编译和 Vite、IDEA 流程保持原样。

## 使用独立编译器

解压 `kjs-kmr-wasm.zip`，在解压目录用支持 Wasm GC 的 Node.js 运行。测试使用 Node.js 23.11。无需安装 npm 依赖或启动 JVM。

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
npm run build:kmr
node bin/kjs.mjs check --backend=kmr examples/kmr-esm
node bin/kjs.mjs compile --backend=kmr examples/kmr-esm
node examples/kmr-esm/.kjs/kmr/kmr-example.mjs
# user=KMR score=42
```

`npm run build:kmr` 先构建 KMR 的 `:commonSourcesZip`，再生成 `compiler/kmr/build/distributions/kjs-kmr-wasm.zip`。本地依赖齐备时可设置 `KJS_OFFLINE=1`。已有独立源码包时，设置 `KMR_IR_SOURCES` 为绝对路径即可跳过前端源码打包。没有 KMR 检出目录时需要本机 Gradle，可用 `GRADLE` 指定可执行文件。实验性编译器单独打包，不随默认 npm 包发布。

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
```

- `test:kmr-backend` 从源码构建发布 ZIP，验证 CLI、跨文件调用、命名实参求值顺序、委托、动态调用和失败时的输出保护，并在临时目录解压运行。另将实际的 `Numbers.kt` 和 `Literals.kt` 连同测试入口编译为 JS，用生成的代码发射第二个可执行模块，验证 32 位溢出和 UTF-16 转义。
- `test:kmr-fragments` 从 KMR 的模块清单计算依赖，逐个编译、导入和调用 12 个无需 actual 的发布单元，再合编去重的 29 个文件，重复全部行为检查。可用 `KMR_LIBRARY_SOURCES` 指定 `kmr-sources-*.zip`。输出与摘要保存在 `compiler/kmr/build/verification/`。
- 默认 KJS 测试保持独立。构建原 CLI 后，资源紧张时可使用 `node --test --test-concurrency=1 test/*.test.mjs`。

## 边界

这是供自举实验使用的后端。支持验证集中的函数、类与继承、接口与 SAM、枚举、数据类、属性、分支、循环、闭包、部分异常处理、访问器、标准库和序列构造。运行时覆盖范围有限，数值边界、可空类型、集合、异常和反射行为仍有差异。缺少通用协程状态机、任意 KLIB 函数体链接、完整 Kotlin/JS ABI、TypeScript 推断、增量编译、源码映射和 Vue 插件处理。遇到不支持的节点或无法链接的符号时应先检查编译诊断。

当前仍需官方 Kotlin 编译器构建最初的 Wasm 编译器。两份发射器源码的自编译只是局部验证，尚未完成前端与后端整体自举。
