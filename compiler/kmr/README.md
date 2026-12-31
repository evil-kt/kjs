# KJS 的 KMR JavaScript 后端

`kmr-k2` 分支提供一个可选的 Kotlin → ES Module 编译器。KMR 负责在内存中生成 `IrModuleFragment`，KJS 用 Common Kotlin 将绑定后的声明、符号与表达式转换为 JavaScript。默认的 KJS 编译和 Vite、IDEA 流程保持原样。

## 整机自举

`npm run bootstrap:kmr-full` 从 KMR 发布源码和 KJS 后端生成完整编译器。这里的编译器包括词法和语法解析、Raw FIR、Resolve、FIR2IR、KLIB 元数据读取和 IR 到 JavaScript 的发射。KJS 默认的 npm、IDEA 和 Vite 流程保持原样。

| 构建阶段 | 输入和执行方式 |
| --- | --- |
| 种子 | 官方 Kotlin 2.5.0 在 JVM 上构建 Wasm 种子和独立的 JetBrains Syntax API 适配库。 |
| 第 1 代 | Wasm 编译器读取 948 份 KMR 前端、10 份 KJS 后端、2 份平台绑定和 1 份入口源码，生成 `compiler.mjs`。 |
| 第 2 代 | 第 1 代在 Node.js 中从同一批 961 份 Kotlin 源码重建编译器。 |
| 第 3 代 | 从第 2 代 ZIP 解压后再次重编译。校验三代编译器的 SHA-256 和后两代完整包内文件的一致性，再编译并执行示例。 |

重建进程关闭 WebAssembly 和子进程权限，只允许读取当代目录。自编译的声明输入只有六个外部 KLIB 的清单和包元数据，既无 KMR KLIB 也无缓存的编译器 IR。`compiler.mjs` 的唯一导入是 `./syntax/api.mjs`。`syntax/` 中仍有独立编译的 JetBrains Syntax API、Kotlin/JS 运行库和适配代码。文件读写和命令行参数由 Node 宿主处理。

## 从独立发行包运行

解压 `kjs-kmr-full.zip`，在解压目录运行以下命令。无需安装 JVM、Wasm 或 npm 依赖。验证环境为 Node.js 23.11。

```sh
printf '%s\n' 'fun main() { println(6 * 7) }' > Main.kt
node --no-expose-wasm dump-raw-fir.mjs Main.kt
node --no-expose-wasm dump-ir.mjs Main.kt
node --no-expose-wasm kjs-kmr-cli.mjs --check Main.kt
node --no-expose-wasm kjs-kmr-cli.mjs --main -o answer.mjs Main.kt
node --no-expose-wasm answer.mjs
# 42
node --no-expose-wasm --max-old-space-size=6144 rebuild.mjs > next.mjs
cmp compiler.mjs next.mjs
```

`source/` 是整机重编译的输入。修改源码后用 `rebuild.mjs` 生成新的编译器。不要将输出直接重定向到正在加载的 `compiler.mjs`。

`--check` 运行至后端验证，成功时不写产物。直接传入若干 `.kt` 文件会把整个模块的 JavaScript 写入标准输出。用 `-o file.mjs` 保存结果，`--main` 在模块初始化后调用唯一的入口。编译失败时进程返回非零状态，并保留已有产物。

也可以传入工程目录。读取 `kotlin.json` 的 `name`、`include`、`exclude`、`compiler.main`、`compiler.moduleKind` 和 `output.type`。工程默认为 `src/**/*.kt`，未提供配置的目录递归读取 Kotlin 文件。默认输出位置是 `.kjs/kmr/<name>.mjs`。这里只处理一个源码模块。宿主需提前提供生成源码、外部声明和 JS 实现。Node.js 23 的 `globSync` 可能打印实验性 API 提示。

归档附带 Kotlin/JS 2.5.0 标准库的清单和声明元数据。显式传入 `--klib` 时使用指定的完整依赖集，可重复此选项。KLIB 用于解析签名。目前可执行实现由本后端运行时、同模块源码或显式的 JS 外部绑定提供。使用 `@file:JsModule("./platform.mjs")` 时，对应路径相对于生成的模块。

## 在工作树构建

开发构建使用 JDK 21、Kotlin 2.5.0、Git 和 KMR 的 Gradle wrapper。从 KJS 根目录执行。默认上游位于相邻的 `../kmr`，需要有 `compiler/ir` 及其源码生成任务。也可以用 `KMR_IR_SOURCES` 指定同版本的 `kmr-ir-common.zip`，并用 `GRADLE` 指定本机 Gradle。依赖已缓存时设置 `KJS_OFFLINE=1`。

```sh
export KMR_HOME="$(cd ../kmr && pwd)"
npm ci --ignore-scripts
npm run bootstrap:kmr-full
node --no-expose-wasm bin/kjs.mjs check --backend=kmr-full examples/kmr-esm
node --no-expose-wasm bin/kjs.mjs compile --backend=kmr-full examples/kmr-esm
node examples/kmr-esm/.kjs/kmr/kmr-example.mjs
# user=KMR score=42
```

验证通过后，发行包位于 `compiler/kmr/build/distributions/kjs-kmr-full.zip`。`compiler/kmr/build/bootstrap-full.json` 记录每一份源码和外部依赖的哈希、各代生成文件的大小及 SHA-256。可直接在 `compiler/kmr/build/full/` 运行解压包中的命令。构建产物不随默认 npm 包发布。

构建时只在解压目录应用 `frontend/` 下的补丁。`stdlib.patch` 补充声明并分离标准库声明生成器，`symbols.patch` 涉及符号、导入和实参映射，`resolve.patch`、`fir2ir.patch` 分别实现解析与 IR 转换所需的增量。前端搭建时将 KLIB 构造器可见性设为 `internal`，以兼容分离构建的桥接层。JS 环境将 JVM 插件键的 `qualifiedName` 改用 `simpleName`，同名插件键可能冲突。整机版本将 `seedMain` 中两份绑定移入单模块，直接调用同一组源码中的 `parseKotlin` 和 `LibraryHeaders.sources`。

## 其他构建入口

| 命令 | 后端选项 | 用途 |
| --- | --- | --- |
| `npm run build:kmr` | `--backend=kmr` | 构建使用 Wasm GC 的种子与 `kjs-kmr-wasm.zip`。 |
| `npm run bootstrap:kmr` | `--backend=kmr-js` | 分离构建 `kjs-kmr-js.zip`。KJS 后端、包含解析器的 Raw FIR 模块、KLIB 读取器和声明生成器各自重建。源码到 IR 的路径保留预编译 KMR/JS 库。 |

分离构建用 `node --no-expose-wasm rebuild.mjs backend`、`support` 或 `parser` 生成对应的同名模块。只有 IR 源码包时，分离构建只编译 26 份解析器源码。要再包含 Raw FIR，设置 `KMR_RAW_FIR_SOURCES` 指向配套的 `kmr-raw-fir-common.zip`。`KMR_RESOLVE_SOURCES` 可用于额外核对 Resolve 依赖闭包。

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

使用 KMR 的 IR 类型。后端按符号身份分配绑定名，每次调用的状态独立。单一公共顶层名字可直接作为 ES 导出。重名顶层导出带包名和序号。当前未承诺跨版本 ABI 稳定。常用集合由数组、Map 和 Set 表示，`Long` 使用 BigInt。生成代码只包含所引用的运行时辅助函数及其依赖。

## 验证

运行 `bootstrap:kmr-full` 后，在 KJS 根目录执行。

```sh
"$KMR_HOME/gradlew" -p "$KMR_HOME" kmrSourcesZip
npm run test:kmr-full
npm run test:kmr-full-trees
npm run test:kmr-full-sources
```

- `test:kmr-full` 测试完整 JS 编译器的命令行和 IR，并逐个编译、执行 12 个无需 actual 的 KMR 发布单元。还会合编去重后的 29 份源码，将生成程序逐份与 Wasm 种子对比。可用 `KMR_LIBRARY_SOURCES` 指定 `kmr-sources-*.zip`。
- `test:kmr-full-trees` 比较自举 JS 与 Wasm 种子的语法树和 Raw FIR。Raw FIR 子进程仅能读取 `compiler.mjs` 和 `syntax/`。报告位于 `compiler/kmr/build/full-raw-fir-comparison.json`。
- `test:kmr-full-sources` 在不使用 KMR KLIB 的条件下，编译原始上游源码中的名称模型、语法模块、Raw FIR、Resolve 和全部前端。每组都检查 IR 文件数，导入生成的 JS 并调用其入口。完整工作树提供 9、26、615、700 和 948 份源码的分组。这些是有重叠的依赖闭包。报告位于 `compiler/kmr/build/frontend-full/results.json`。
- `npm run test:kmr-full-ir` 核对 KMR 工作树中的 K2/JS 参考输出。它会先校验源文件、KLIB 和参考 IR 的摘要，再与整机生成的降级前 IR 文本逐字节比较。报告位于 `compiler/kmr/build/full-k2js.json`。参考输出由上游的 `checkJsIr`、`checkCrossKlib`、`checkKvueRuntime`、`checkKvui` 生成。可用 `npm run test:kmr-full-ir -- js-parity cross-klib` 只检查前两组。
- 分离构建保留 `test:kmr-js`、`test:kmr-parser`、`test:kmr-raw-fir` 和 `test:kmr-frontend`。Wasm 种子可用 `test:kmr-backend`、`test:kmr-fragments` 以及 Gradle 的 `jvmTest`、`wasmJsNodeTest` 验证。默认 KJS CLI 继续使用独立的测试套件。

## 边界

自举验证覆盖当前 KMR 实现本身。已验证的 IR 一致性仅适用于对应输入集。KMR 前端支持的 Kotlin 语法、类型推断和诊断仍有限。JS 后端覆盖当前编译器使用的语言特性，尚缺通用协程状态机、任意 KLIB 函数体链接、完整 Kotlin/JS ABI、增量编译和源码映射。数值边界、反射、正则、集合和异常行为仍可能与官方实现有差异。KVUE 与 KVUI 的 IR 对照不涵盖应用打包、渲染或插件执行。
