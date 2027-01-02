# kjs 工程指南

[快速上手](../README.md) · [类型系统](type-system.md) · [独立 npm 包](../examples/klib/README.md) · [IDEA](../idea/README.md)

本文的命令默认从仓库根目录运行。先执行 `npm ci` 安装依赖并构建 CLI。示例和工具的本地归档由相应的 `pack` 脚本生成，存放在 `release/` 下。

## 运行示例

在仓库根目录执行下列命令。若使用独立模板，直接在解压后的 `kvue-vite` 目录里运行相同命令。

```sh
npm ci
npm run dev
npm run build
npm run preview
```

开发服务器持续运行，可以在另一个终端执行生产构建。示例是一个阅读进度管理器，支持搜索、分类、页数校验和本机保存。仓库中的生产输出为 `examples/kvue-vite/dist/`，独立模板的输出为 `dist/`。只需部署该目录。

- [应用配置](../examples/kvue-vite/package.json) 使用 Vue 3.5.44、本地 `@icecreamqaq/kvue` 压缩包和 kjs 工作区依赖。`npm run pack:starter` 会把 kjs 和 KVUE 两个 npm 包放入模板的 `vendor/`，并生成独立的 `package-lock.json`。
- [Shelf.kt](../examples/kvue-vite/src/Shelf.kt) 管理搜索、筛选和已保存的页数。书卡将封面和进度编辑器分开，未提交的草稿属于 [ProgressEditor.kt](../examples/kvue-vite/src/ProgressEditor.kt) 自己的 `ref`。
- [catalog.ts](../examples/kvue-vite/src/catalog.ts) 负责图书数据和进度存储。Kotlin 调用 TS 的泛型 `select` 和对象方法，TS 再调用 Kotlin 导出的 `percentage`。
- [main.ts](../examples/kvue-vite/src/main.ts) 从 `virtual:kotlin` 导入根组件，调用一次 `createApp`。开发时由 Vite 插件接管热更新，应用无需编写 `import.meta.hot.accept`。

### 协程与异步回调

在仓库根目录运行 `npm run demo:coroutines`。打开 [Main.kt](../examples/async-books/src/Main.kt) 可查看 `Promise.await()`、可空的 `suspend` 导出和事件处理器。用 `npm run idea:coroutines` 验证未保存的代码，使用 `npm run pack:async-books` 生成独立工程。按环境启用结构化并发、生命周期和异步迭代见[协程与 Promise](coroutines.md)。

## IntelliJ IDEA 原生工程支持

从 `0.0.1` 起，Kotlin 公开声明默认导出。升级时可用 `@JsIgnore` 隐藏单项，或在文件顶部加 `@file:dev.kjs.JsIgnore` 保留旧的显式导出方式。详见[导出说明](typescript-exports.md#默认导出与主动隐藏)。

[跨包互操作和运行时说明](interop-round.md)涵盖双向引用、文件级导出、结构重载、同步迭代和共享运行时检查。

[GitHub Releases](https://github.com/evil-kt/kjs/releases) 提供可独立安装的 IDEA 2026.3（263.*）插件。在仓库运行 `npm run pack:idea:installed` 会生成正式插件 ZIP 与打包书架。

1. 在 **Settings → Plugins → ⚙ → Install Plugin from Disk** 选择 `release/kjs-idea-0.0.5.zip`，按提示重启。
2. 解压 `release/kvue-idea-starter.tar.gz`，进入 `kvue-idea`，运行 `npm ci`。如果跳过了安装脚本或需要补充工具链缓存，执行 `npm run setup`。
3. 通过 **File → Open** 打开应用目录。无需预先生成 `.idea`、运行 Vite 或执行 `kjs idea`。只信任你认可的项目，插件会使用项目自己的 Node 程序与 KSP 处理器。
4. 等待第一次 KSP 生成和 IDEA 索引完成。在 `Shelf.kt` 的 `select(arrayOf("key"))` 回调内输入 `book.`，应只看到 `key`。将参数改为 `arrayOf("key", "title")`，会多出 `title`。访问 `book.author` 应报错，把 `author` 加到所选字段后即可解析。

仓库中的 `npm run idea:shelf`、`npm run idea:types` 和 `npm run idea:klib` 使用同一启动器。默认从 macOS 的 `~/Applications/IntelliJ IDEA.app/Contents` 读取安装，其他位置请设置 `IDEA_HOME`。启动器使用原版 IDEA 和内置 Kotlin 插件，隔离 kjs 插件、配置与索引。详见 [IDEA 说明](../idea/README.md)。

### 导入行为

- [跨语言重构](../idea/README.md#跨语言引用与原生重构)可从 Kotlin 导出类的属性声明或同一环境内的 Kotlin、JS、TS、Vue 静态引用发起。使用 [Book 示例](../examples/idea-references)核对同名反例、解构、改名后的跳转与整体撤销。
- [实时反向声明](live-typescript.md)支持未保存的 Kotlin 类属性、方法与顶层函数。使用 TS 6 和 IDEA 的 JavaScript 插件，让 TS 的 `paths`、`rootDirs` 优先选择 `.kjs-idea` 中的声明。Kotlin 改动会在编辑器内生效，Vite 和命令行仍使用磁盘内容。
- [打开器](../idea/src/PackageOpen.kt) 支持选择 `kotlin.json`、相邻的 `package.json` 或直接打开应用目录。[项目服务](../idea/src/ProjectSync.kt) 从 workspace 向上找 kjs。不同源码目录的模块分别导入，同一个目录的多种编译配置使用 **Tools → Select kjs Environment** 切换。IDE 找不到 Node 时可设置绝对路径 `KJS_NODE` 后重启。
- [工程模型](../idea/src/ProjectModel.kt) 在 IDEA 中注册 Kotlin/JS facet、`src`、生成源码根 `.kjs-idea/kotlin` 和实际解析出的 JS KLIB。书架包含 Kotlin 标准库、DOM、KVUE Runtime、KVUI 和一份共享的 kjs 标记库。IDEA 可以把这些配置保存在自己的 `.idea` 下，项目无需维护模板模块文件。
- [Node 导入程序](../tool/idea.mjs) 复用 CLI 依赖解析、TS 绑定和 KSP，先启用 Kotlin 补全，再在后台为 TS 生成 Kotlin 导出的 `.d.mts`。Kotlin 调用 TS 的投影可以只用 `package.json`。TS 侧对 `virtual:kotlin` 的模块解析还要用 [tsconfig.json](../examples/kvue-vite/tsconfig.json) 里的 `paths`，书架模板已配置。
- 保存本地 TS 入口、包配置、锁文件或 Kotlin 声明会触发重新同步。普通 `RenderFun` 实现修改和类中非 inline 块体函数使用与 Vite 相同的 PSI 规则，保留原有推断服务。依赖安装完成后可以使用 **Tools → Sync kjs Project** 手动重试。
- 可在同一个应用目录定义多个环境，每个环境按 `include` 独立发现 JS 导入。源码根重叠时，点击 IDEA 状态栏的 `Kotlin/JS · 环境名` 切换[分析环境](../idea/README.md#多环境工程)。不会自动安装 npm 包。首轮依赖下载、生成代码和反向声明会有等待时间。执行和打包使用 `npm run dev` 与 `npm run build`。

## 验证 KVUE 组件热更新

1. 选择“在读”，搜索“海风”，在《海风来信》的“记录进度”中输入 `167`，先不保存。
2. 修改 [ShelfHeader.kt](../examples/kvue-vite/src/ShelfHeader.kt) 类内的“私人阅读空间”。控制台应显示 `[kjs] reload shelf.ShelfHeader`，页头更新，搜索、筛选和草稿保持原样。
3. 再修改 [BookCover.kt](../examples/kvue-vite/src/BookCover.kt) 类内的副标题。控制台应只新增 `[kjs] reload shelf.BookCover`。同一张书卡的编辑器仍显示 `167`，点保存可看到 `167 / 256 页 · 65%`。

开发构建利用 [Kotlin IR](../compiler/fir/ComponentIndex.kt) 获取顶层 `@VueComponent` 类的全限定名与源码范围，结合 [KSP 生成的定义](../tool/hmr.mjs) 计算每个类的版本和共享代码版本。同一文件可包含多个组件。[Vite 插件](../tool/vite.mjs) 接收新的 Kotlin ESM，[客户端](../tool/hmr-client.mjs) 通过 Vue 的开发运行时按组件 ID 调用 `reload`。旧父组件之后挂载的新子组件也会使用最新的 `setup`。

替换粒度是组件类型。修改封面会更新所有已挂载的封面。被替换的组件和它的子树可能重建，修改根组件也会重置本地状态。增删组件、修改 KSP 生成的接口（例如 props 或事件）或缺少可靠的组件映射时，可能回退到整页刷新。编译或类型检查失败时，保留上次成功产物。

## 开发态增量编译

从 0.24.0 起，分文件开发模式可以在同一环境内处理[文件增删、移动和类成员 ABI 变化](source-tree.md)。终端会区分 Kotlin 重编、JS 重新链接和旧输出清理。源码集合变化不会自动触发整页刷新。

默认的 ESM 输出可以[跨文件计算 ABI 失效范围](abi-invalidation.md)。新增顶层函数、修改签名或显式导入时，K2 根据名字查找记录选择受影响的文件。只为提供新导出而改变的 JS 文件，可以复用 Kotlin 编译结果。下面是开发模式的基本行为。

KVUE 开发服务器默认启用。[Node 工作线程](../tool/incremental.mjs) 持有 TS 推断服务，通过标准输入输出驱动[常驻 Kotlin 编译器](../compiler/dev/Incremental.kt)。每个开发会话有独立的编译缓存。使用锁定的 Kotlin 2.5.0 内部 API，升级编译器时需要重新验证。手动注册 Vite 插件时可用 `kotlinJs({ incremental: false })` 切回全量编译。

| 终端标记 | 触发条件 | 执行内容 |
| --- | --- | --- |
| `cold` | 启动服务、增删源码或声明变化 | 建立 KLIB 和 JS 缓存。输入未变时可复用 KSP 生成物。局部记录变化无需预先发现投影接口 |
| `incremental` | `override val body = RenderFun { … }` 内的逻辑或类中非 inline 块体函数的实现变化 | 用 Kotlin PSI 核对声明，复用 KSP 生成物和常驻 FIR，编译变更的文件，按源文件更新 ESM |
| `text` | 改动仅涉及 IR 确认的 KVUI 普通字符串实参 | 对照上次 KLIB 源码和编译器标记的范围更新字符串值。此时无需调用 Kotlin 编译器，下一轮逻辑编译会一并处理这些改动 |

文案路径只接受不含转义、插值和控制字符的普通字符串。表达式和传给 TS 的字符串走 Kotlin 检查。开发、检查和生产编译都不运行 Kotlin 整程序 DCE。详见 [Kotlin/JS 开发构建的增量缓存](https://kotlinlang.org/docs/js-ir-compiler.html#incremental-compilation-for-development-binaries)。

终端的 `KLIB` 和 `link` 分别记录 Kotlin 前端及 JS 链接用时。`Vite → Vue DOM → ack` 从 Vite 收到变更算到浏览器在 Vue `nextTick` 后发回回执，包含本地通信，不含文件监听前的等待和屏幕绘制。独立跑 `npm run bench:hmr -- 6` 会复制书架到临时目录，依次测量 6 次文案修改及 6 次表达式修改，检查编译文件列表和报错后恢复。这组数据只含构建和工作线程通信。

### 常驻 FIR 前端

[FirWorkspace.kt](../compiler/dev/FirWorkspace.kt) 在开发服务首次编译时保留项目 FIR Session、已解析的源文件和依赖库的符号提供器。还会在内存中保存每个源文件的 KLIB 元数据和序列化 IR。声明保持稳定时，每轮为变更文件新建一个短期源码 Session，复用原工程的依赖库 Session 和未变更文件的 FIR。旧版本的变更文件从两组符号查找路径中排除，诊断与作用域缓存独立。连续编辑同一文件时复用上轮已过滤的索引。

- `FIR prime` 表示建立项目缓存。`FIR resident` 表示只分析变化的文件，将它的序列化 IR 直接交给 JS 后端。日志中的 `view/resolve/convert/serialize` 分别记录建立符号视图、解析与检查、FIR 转 IR、预处理与序列化的用时。`KLIB` 字段保留原有名字，统计从接收构建指令到前端完成，包括 PSI 检查。常驻路径无需重写整个 KLIB 压缩包。
- `FIR archive` 表示需要完整的 KLIB。打包时会重新处理上次写盘后在内存中修改过的文件，合并其他文件缓存。源码集合、声明、导入或投影边界变化仍可能触发冷构建。
- 设置 `KJS_RESIDENT_FIR=0` 可以退回 `makeJsIncrementally`。设置 `KJS_VERIFY_FIR=1` 则会从同一份源码独立运行常规前端和 JS 后端，比较应用入口 `.mjs` 和 `.d.mts` 的字节内容。对照编译只用于检查，默认关闭。

### 常驻 JS IR 后端

首次链接使用 Kotlin 原有的 JS 增量管线。[Resident.kt](../compiler/dev/Resident.kt) 在执行 lowering 前建立符号索引，保留 `JsIrBackendContext`、内建类型、标准库和依赖声明。单个组件文件的实现发生变化时，后端直接读取本轮的内存 IR，或从 KLIB 读取该文件。文件内部声明使用新符号，跨文件引用通过稳定签名绑定到已有声明。后端只转换该文件，再由 Kotlin 的 `JsExecutableProducer` 组装 ESM。已改文件的 JS AST 以序列化形式保存，防止下一次模块组装修改原缓存。

- `IR prime` 表示建立会话。`IR resident` 表示复用，`read/lower/emit` 分别是重读文件、转换 IR、生成并写入 JS 的毫秒数。
- 按模块输出时，同轮涉及多个文件、未识别的依赖符号或无法安全完成转换时，`IR rebase` 会重新运行 Kotlin 的增量缓存管线。按文件输出可以一次更新多个相关文件。若初始图里缺少新引用的外部符号，则[重新建立完整会话](../benchmarks/native-interop/README.md#链接顺序与重建边界)。为限制长期运行的对象数量，连续复用 128 轮后也会重建上下文。
- 使用 `KJS_RESIDENT_IR=0 npm run dev` 可保留增量前端并切回常规 JS 版链接器。`KJS_VERIFY_IR=1` 会额外跑独立缓存的 K2JS，逐字节比对应用入口 `.mjs` 和 `.d.mts`，不一致时停止发布。该模式用于核对结果，额外的编译会增加实际等待时间。

### 0.8.0 书架实测

复用 FIR 后，54 次 Kotlin 逻辑修改的前端中位数从 628 ms 降至 44 ms，Vite 检测到变更至 Vue 更新 DOM 并回执的中位数从 813 ms 降至 110.5 ms。每轮都复用 16/17 份 FIR，仅重新解析一个文件。所有样本经过 Kotlin 前端和 JS IR 后端，未包含 `text` 路径。首次建立编译缓存用时 93.1 秒。

| 场景 | 前端中位数 | JS 后端中位数 | DOM 回执中位数 | 回执 P90 | 回执范围 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 页头表达式，36 次 | 41.5 ms | 26 ms | 107 ms | 207 ms | 83–532 ms |
| 封面逻辑，18 次 | 52 ms | 38 ms | 123 ms | 200 ms | 80–475 ms |
| 合计，54 次 | 44 ms | 28 ms | 110.5 ms | 203 ms | 80–532 ms |

若从脚本写文件算到观察到回执日志，中位数为 155 ms，P90 为 252 ms。详见[测量说明](../benchmarks/README.md)和[逐轮数据](../benchmarks/kvue-resident-fir.csv)。这些数据来自一次本机开发会话，重建上下文、跨文件变更及首次编译的延迟更高。

### 0.7.0 书架实测

同一组 36 次页头表达式修改，JS 后端中位数从 1,387 ms 降到 95 ms，浏览器 DOM 回执从 1,884 ms 降到 813 ms。另对六个可见封面做了 18 次代码结构变化，DOM 回执中位数为 797.5 ms。两组均重新编译 Kotlin，并且全部走 `IR resident`。首次建立缓存耗时 107.2 秒，未计入表格。

| 场景 | KLIB 中位数 | JS 后端中位数 | DOM 回执中位数 | 一秒内完成 | 回执范围 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 页头表达式 | 673.5 ms | 95 ms | 813 ms | 29 / 36 | 335–2,289 ms |
| 封面逻辑 | 583.5 ms | 175.5 ms | 797.5 ms | 14 / 18 | 534–1,357 ms |

这些数据来自一次本机开发会话。参见[测试方法与边界](../benchmarks/README.md)和[逐次数据](../benchmarks/kvue-resident-ir.csv)。

### 0.6.0 书架基线

在 macOS arm64 上，单个浏览器连接本地 Vite。先改 `ShelfHeader.kt` 的普通文案，再把参数改成 `"Shelf live 1".uppercase()` 一类的 Kotlin 表达式，每次都写入新值，等浏览器回执后再继续。下表是[这次运行的 44 条记录](../benchmarks/kvue-hmr.csv)。首次建立缓存单独耗时 104.6 秒，未计入热更新。

| 改动 | 样本数 | KLIB 中位数 | JS 链接中位数 | Vite 到 DOM 回执中位数 | 回执范围 |
| --- | ---: | ---: | ---: | ---: | ---: |
| KVUI 普通字符串 | 8 | 跳过 | 跳过 | 28.5 ms | 23–105 ms |
| Kotlin 表达式 | 36 | 453 ms | 1,387 ms | 1,884 ms | 1,312–3,178 ms |

所有增量轮次都只编译 `ShelfHeader.kt`，搜索词、筛选和未提交页数保持不变。机器负载、JVM 预热程度和改动范围都会影响这些结果。

## 从 npm 加载 Kotlin/JS 包

Kotlin 2.5.0 的 ES2015、ES2020 ESM 产物统一引用 [`@evil-kt/stdlib`](shared-stdlib.md)。默认产物包含源文件实现、公开导出适配器和模块入口。发布 npm 库时将整个输出目录加入 `files`。只分发一个业务 ESM 的项目可显式传 `-Xir-per-module`，仍然引用外部标准库。`klib` 和 `check` 不生成 JS。

kjs 不执行整程序 DCE，使用 Rolldown 连接本地 TS/JS 时也关闭 Tree Shaking。最终应用交给 Vite、Bun 或 esbuild 按完整依赖图打包。迁移旧项目时删除 `output.stdlib`。ES5、非 ESM 及 Kotlin 2.4.21 属于兼容路径，不使用 Kotlin 2.5.0 的共享 JS ABI。

在仓库根目录运行 `node bin/kjs.mjs deps examples/kvue-vite`。独立模板里用 `npx kjs deps`。输出包含每个 Kotlin 包的来源、KLIB 模块名、JAR 服务入口、授权状态和文件摘要。这个命令只读取文件，不启动 JVM，可以在授权插件前运行。

[KVUE 的 package.json](../packages/kvue/package.json) 定义了包格式。发布者可以给纯 Kotlin/JS 库使用更小的声明。

```json
{
  "name": "@example/format",
  "version": "1.0.0",
  "kjs": {
    "format": 1,
    "kotlin": "2.5.0",
    "libraries": ["./klib"]
  }
}
```

- [解析器](../src/packages.ts) 从应用声明的 npm 依赖和开发依赖出发，继续解析带 `kjs.format` 的包的运行时依赖、可选依赖和 peer 依赖。支持 npm 提升、工作区软链接和嵌套安装。普通 JS 包无需额外配置。当前支持 `node_modules` 布局和原始包名。
- `libraries`、`processors`、`compilerPlugins` 接受包内相对文件路径，或包含相应文件的一级目录。前者读取 JS KLIB 的 `default/manifest`，相同模块相同内容只加载一次，内容冲突时中止构建。后两者分别是 KSP 和 Kotlin 编译器的完整类路径，允许共用辅助 JAR。kjs 从 JAR 的 `META-INF/services` 识别 `SymbolProcessorProvider` 和 `CompilerPluginRegistrar`，每种已声明的类路径至少要有一个入口。
- 新工程省略插件列表时，会自动运行满足平台条件的 npm 处理器和编译器插件。这些插件有当前用户的执行权限。先用 `kjs deps` 核对来源，提交锁文件。可在 `kotlin.json` 设置 `trustedPlugins` 只信任部分包。旧式 `package.json.kjs` 应用继续使用显式授权。可选的包内 `kjs.integrity` 按相对路径记录 SHA-256。
- 包里的 `kotlin` 和 `ksp` 表示要求的宿主版本，声明时须与 kjs 工具链一致。`hmr` 是可选的 Vue 组件适配配置，指定注解、KSP 生成的定义、渲染属性和允许热替换文本的包名。当前一个应用支持一个组件适配器。没有适配器的包仍可参与普通编译。
- `npm run pack:kvue` 只供制包时使用。[打包脚本](../packages/kvue/pack.mjs) 按[独立的产物锁](../packages/kvue/artifacts.lock.json) 校验已有发布产物，缺失时从 Maven Central 下载，再写入书架的 `vendor/`。应用安装和构建直接使用 npm 包内的文件。变更包内容时请同步更新版本、本地依赖路径和 npm 锁文件。

### 直接消费本地 KMP 产物

从 0.0.6 起，可以在每个环境的 `localKlibs` 中指定已打包的 Kotlin/JS `.klib` 文件或只含一层产物的目录。路径相对于声明它的配置文件，支持 `extends`。例如，保留 KVUE npm 包提供的 KSP、编译器插件与 Vue 绑定，仅把应用的业务 KLIB 换成同一工作区的构建结果。

```json
{
  "platform": "browser",
  "dependencies": [],
  "localKlibs": [
    "../KVUE/kvue-runtime/build/libs",
    "../KVUE/kvui/build/libs"
  ]
}
```

`dependencies: []` 会关闭所有自动发现的 npm 业务 KLIB。还有其他业务依赖时，请在该列表中显式保留所需包。也可以省略 `dependencies`，同时使用 npm 与本地依赖。同一模块、同一摘要只链接一次，内容不同则报告两个来源。目录中混有多个版本时请直接指定文件。该选项不会扫描 JAR、执行 Gradle 或新增 JS 依赖。

`kjs env`、`kjs deps` 和 `kjs why <模块名>` 可核对最终路径和摘要。IDEA 同步把外部文件纳入工程输入，Vite 监听文件替换。替换不完整时修复同一路径即可。当前按环境重建，成功后允许整页刷新。见[失效与恢复对照](abi-invalidation.md#上游包装类的方法体失效)。

## kotlin.json 工程配置

运行 `npm run test:npm`，把 `release/npm/` 中验证过的压缩包复制到目标项目后执行 `npm install -D ./evil-kt-kjs-0.0.5.tgz`。npm 直接安装到工程时，安装脚本会读取已有配置并预取工具链，首次使用默认写入 `"platform": ["kotlin", "es"]` 和编译器版本。可通过 `KJS_PLATFORM=browser KJS_KOTLIN_VERSION=2.5.0 npm install -D ./evil-kt-kjs-0.0.5.tgz` 指定初始值。安装脚本不覆盖已有文件。禁用安装脚本、使用工作区提升或预取失败时，可显式执行以下命令。

```sh
npx kjs init --platform browser --kotlin-version 2.5.0
npx kjs env
npx kjs setup
npx kjs compile
```

未指定平台时，安装钩子和 `kjs init` 为新工程同时启用 Kotlin 标准库与 ES2022 类型声明。这样首个 TS 或 JS 文件就可以使用 `Array`、`Promise` 等基础类型。需要浏览器或 Node.js 的宿主 API 时，显式选择 `browser` 或 `node`。

初始化只创建缺失的配置。已有工程若使用 `"platform": "kotlin"` 并需要 JS/TS 混编，可将该字段改为 `"platform": ["kotlin", "es"]`。手写配置省略 `platform`、使用 `[]` 或 `"none"` 时，仍不自动注入标准库。

旧工程缺少 `kotlin.json` 时仍能读取 `package.json.kjs`，`kjs init` 会迁移已有的模块名和绑定。`KJS_SKIP_INSTALL=1` 可跳过安装钩子。CLI 从当前目录或给定路径向上查找最近的 `kotlin.json` 或 npm 工程边界。Node、Vite 和 IDEA 的解析入口是 [project.mjs](../tool/project.mjs)。

### 单环境

```json
{
  "$schema": "./node_modules/@evil-kt/kjs/schemas/kotlin.schema.json",
  "platform": "browser"
}
```

默认名称为 `app`，匹配 `src/**/*.kt`。书架的 [kotlin.json](../examples/kvue-vite/kotlin.json) 只设置模块名、平台和源文件范围。配置格式见[工程 Schema](../schemas/kotlin.schema.json) 和[平台 Schema](../schemas/platform.schema.json)。CLI 会拒绝未知字段。

### 多模块

数组中的环境必须有唯一的 `name` 和显式的非空 `include`。每个环境分别选择工具链、平台、源码、TS 配置、插件和产物。CLI 缓存按合并后的环境配置和实际依赖计算。在同一份 JSON 中修改一个环境，不会让无关环境的缓存失效。Vite 只重建已加载的受影响环境及其下游，保留无关环境的常驻编译器。配置变更仍可能刷新浏览器。包清单、锁文件等公共输入变化时，所有使用它们的环境会重新检查。完整工程见 [examples/environments](../examples/environments/kotlin.json)。

```json
[
  {
    "name": "shared",
    "include": ["shared/**/*.kt"],
    "platform": "kotlin",
    "output": { "type": "klib" }
  },
  {
    "name": "cli",
    "include": ["cli/**/*.kt"],
    "platform": "node",
    "dependsOn": ["shared"],
    "friends": ["shared"],
    "output": { "type": "application", "dir": "dist" }
  }
]
```

在仓库根目录可直接执行以下命令。

```sh
node bin/kjs.mjs env examples/environments --env cli
node bin/kjs.mjs compile examples/environments
node examples/environments/dist/cli.mjs
node bin/kjs.mjs check examples/environments --env web
```

| 选项 | 规则 |
| --- | --- |
| `extends` | 先按列表顺序加载基础配置，最后应用当前环境。`compilerOptions`、`typescript`、`output` 和 `bindings` 各自按字段合并一层，数组整体替换。文件路径相对声明它的文件 |
| `include`、`exclude` | Kotlin 源文件 glob。自动排除 `node_modules`、构建缓存和 `dist`。KSP 只接收筛选后的源码与本环境的生成绑定 |
| `dependsOn`、`friends` | 依赖按拓扑顺序构建。`friends` 必须同时列入直接依赖，可访问对应模块的 `internal` 成员。使用完整 KLIB 内容判断下游缓存是否失效 |
| `dependencies` | 选择 npm 包提供的 KLIB。可包含接入 TS 绑定的 JS 包。平台提供的库独立于这个列表 |
| `ksp`、`compilerPlugins` | 按 npm 包名选择处理器和编译器插件。显式选择编译器插件时，列表中的 `"kjs"` 表示保留内置 FIR 投影和组件索引 |
| `plugins` | 按 npm 包名选择 [Node 绑定插件](binding-plugins.md)。省略时自动发现，`[]` 禁用。插件在构建与受信任的 IDEA 工程导入时执行，可生成 Kotlin 源码 |
| `kspOptions`、`compilerPluginOptions` | 处理器使用键值字符串映射。编译器插件按插件 ID 分组，组内同样使用字符串映射 |
| `compilerOptions` | 默认 Kotlin 2.5.0、ES2015、ESM、生成声明、关闭源码映射。平台默认值可覆盖这些初值，显式环境设置优先。`version` 也可选 2.4.21。另有 `languageVersion`、`apiVersion`、`optIn`、`freeCompilerArgs`、`target`、`moduleKind`、`main`、`generateDts`、`sourceMap`。插件自身的版本要求仍生效 |
| `typescript` | `config` 指向 tsconfig 文件，`types` 补充声明，`files` 可指定参与检查的脚本，`api` 暴露本地 TS/JS 模块，`npm` 选择包及具名导出。`fallback` 可选 `typescript`、`error`、`dynamic`，默认 `typescript` |
| `output` | `type` 可选 `klib`、`library`、`application` 和 `check`。默认 `library`，`application` 默认调用 main。`name` 设置产物名，`dir` 复制发布文件，`check` 只检查 |
| `java` | 固定使用指定的 Java 可执行文件或 JDK/JRE 安装目录。相对路径以声明该字段的配置文件为准。优先于 `runtime` |
| `runtime` | 未指定 `java` 时默认 `auto`，依次尝试 `JAVA_HOME`、`PATH` 和托管 JRE。`system` 只使用本机 Java，`managed` 只使用锁定的 Zulu 21 |
| `libraries` | 兼容额外的 Maven KLIB，使用 `{"group:artifact:version":"64位SHA256"}` 显式锁定 |

在 `kotlin.json` 的环境中设置 `"java": "./tools/jdk-21"`，kjs 会使用该目录下的 `bin/java`。也可以直接写 `"java": "/opt/jdk-21/bin/java"`。macOS 还支持包含 `Contents/Home` 的 JDK 包目录。每个环境可以指定不同的 Java。指定路径无效、无法启动或版本低于 Java 21 时，`kjs setup` 会报错，不会切换到其他 JVM 或下载托管 JRE。

运行 `kjs env` 可查看与 IDEA 导入模型共享的解析结果。`java` 显示配置路径解析出的绝对路径，查询本身不会执行该文件。`kotlin` 列出源文件，`kotlinVersion` 表示编译器版本。旧配置需要删除 `output.stdlib`，支持的 ESM 环境自动共享标准库。

`dependencies`、`ksp`、`compilerPlugins` 各自独立。省略时扫描全部适用的包，`[]` 禁用该类，非空数组只选列出的包。`compilerPlugins: []` 也关闭内置 TS 调用投影和组件级 HMR。禁用某个库不会自动关闭独立选择的处理器，需自行确保类路径兼容。

### 查看依赖来源

```sh
npx kjs env --explain
npx kjs deps --env shelf --explain
npx kjs why @icecreamqaq/kvue
npx kjs why 'vue#Ref'
npx kjs why com.IceCreamQAQ.KVUE.ksp.ComponentProcessorProvider
```

`env --explain` 和 `deps --explain` 按环境输出 JSON。`explanation.settings` 按生效顺序列出每个配置字段的来源，最后一项生效。`platforms`、`types`、`modules` 和 `runtimes` 分别记录平台、声明、环境依赖和标准库或协程的来源。查询只读包清单、声明和已选构件，不执行 npm 入口或插件。

`why` 接受包名、`包名#导出名`、环境依赖名、KLIB 模块名、构件文件名或 JVM 服务类名。可在名称后给出工程目录，用 `--env` 指定环境。`via` 从当前工程开始列出中间包。`roles` 按角色说明自动发现（`discovered`）、显式选择（`selected`）、筛选排除（`excluded`）、平台不匹配（`missing-platform`）或未获信任（`untrusted`）。普通 JS 包的 `available` 表示允许按需导入。`symbol.declarations` 可以定位 TS 的具名导出及重导出。查询没有匹配项时返回非零退出码。

### 自定义平台

需要 `Job`、`Flow` 或可取消的任务时，在环境中加 `"coroutines": true`。kjs 会通过[项目的包管理器](npm-release.md#项目如何取包)获取 `@evil-kt/coroutines`，校验 KLIB 并合入编译依赖。`dependsOn` 下游自动继承，其他环境独立选择。`kjs env` 的 `runtimeLibraries` 列出各自选定的版本。`dependencies: []` 控制 npm 包的发现，不会取消显式选择的运行时库。

`platform` 支持字符串或数组。`["browser", "node"]` 让一个模块同时使用两套 API。若要分别验证两种宿主，可让两个环境使用同一批源文件。省略、`[]` 和 `"none"` 都不自动注入标准库。此时基础声明也必须由项目提供。想保留 Kotlin 的 `Int` 等类型可用 `"kotlin"`。内置平台包括 `kotlin`、`es`、`dom`、`browser`（别名 `web`）、`node`、`bun`，见 [platforms](../platforms)。Node 和 Bun 类型跟随工具打包，声明不会在运行时注入全局变量。

```json
{
  "name": "game",
  "extends": ["kotlin", "es"],
  "libraries": ["./lib/engine.klib"],
  "types": ["./host.d.ts"],
  "bindings": { "globals": ["engine"], "modules": ["node:fs"] },
  "compilerOptions": { "target": "es2015" }
}
```

可直接使用 `"./game.json"`。在本工程或 npm 包的 `package.json` 中注册 `"kjs": { "platforms": { "default": "./game.json", "editor": "./editor.json" } }` 后，可分别用 `"#editor"`、`"@scope/game"` 和 `"@scope/game#editor"`。包名须在依赖中声明。平台描述文件只提供库、声明和默认选项，不能启用 JVM 插件。平台按继承顺序展开，重复的文件只处理一次，后者的默认选项覆盖前者，环境自己的设置优先。`kjs env` 的 `platformNotes` 列出重复的顶层引用和被覆盖的默认选项。多个文件不能声明同一个平台名。内置名称、`web` 和 `none` 均保留，平台继承链也不能把 `none` 与其他平台放在同一列表。

平台提供的类型和 KLIB 不受 `dependencies: []` 影响。禁用标准库的自定义宿主可自行提供基础声明。若缺少 Kotlin 的 `Int` 等内置类型，可选用 `kotlin`。TS2318 提示缺少 `Array` 等全局类型时可加 `es`，同时核对 tsconfig 中的 `lib` 和 `noLib`。

普通 Kotlin npm 包可用 `"kjs": { "format": 1, "requires": ["dom"] }` 声明所需能力。自动扫描跳过不匹配的包，显式要求时给出错误。KVUE 的本地包使用了此约束。

### Kotlin 导入 JS 和 TS

直接写 `import local.catalog.select`、`import npm.vue.capitalize` 或 `import node.fs.existsSync` 即可按环境发现模块和具名导出。使用 `import local.store.default as BookStore` 导入默认值，使用 `import npm.vue.Ref` 引入命名类型。详见[透明导入的路径规则、IDEA 补全和双向检查](transparent-imports.md)。

显式配置仍然可用。全局绑定在 `dev.kjs.globals`、配置的本地 API 在 `dev.kjs.tables`、npm 导出在 `dev.kjs.npm.<别名>`。例如 `"typescript": { "npm": { "fs": { "package": "node:fs", "exports": ["existsSync"] } } }`。通过旧配置载入的类也使用[命名类型与构造器](named-types.md)的规则。直接导入模块可同时使用其中的类型、值和命名空间。全局变量和部分原有的对象绑定仍使用外部接口或 `dynamic`。标注宿主全局变量只描述其类型，运行时应提供对应实现。

### Vite

在默认的分文件开发模式中，插件默认根据 K2 成员查找和 Vite 实际导入关系筛选无状态类方法的更新。`LabelsForShelf.title` 改动只重载页头。可用 `kotlinJs({ memberHmr: false })` 关闭筛选，保留增量编译和原有模块级 HMR。详见[适用条件和对照结果](member-hmr.md)。

开发服务器会将 Kotlin 编译器的错误位置和源码传给 [Vite 错误浮层](vite-diagnostics.md)。配套 IDEA 工程导入完成后，点击位置可直接跳转。首次编译出错仍能打开页面，修复或撤销后自动恢复。`kjs check` 和生产构建继续以非零退出码报告编译失败。

默认 ESM 配置中，TypeScript 可以写 `import { bookshelf } from "./App.kt"`。kjs 保存嵌套的 ESM 与类型声明，普通 Kotlin 函数体改动也可以只编译一个文件，Vite 沿实际导入关系定位接收更新的组件或 TS 模块。参见[直接导入、类型配置和实测](kt-imports.md)以及[首轮分文件对照](per-file.md)。

| 命令 | 检查和输出 |
| --- | --- |
| `kjs check` | 检查 Kotlin 和 TS，仅更新内部缓存及声明。保留 `output.dir` 中的文件和时间戳。 |
| `kjs types` | 为[独立 TypeScript 检查](kt-imports.md#独立-typescript-检查)准备声明。 |
| `kjs compile` | 检查完成后复制所选环境的分文件 ESM、声明、映射与配置要求的 KLIB 到 `output.dir`。未指定目录时保留在内部缓存。 |
| `kjs build` | 有 HTML 或 Vite 配置时运行 Vite 生产构建，其他工程执行 `compile`。 |

`check` 和 `compile` 默认处理所有环境。`--env NAME` 选择该环境及其依赖。任一所选环境的 Kotlin 或 TS 检查失败都会返回非零退出码，独立构建保留上一轮正式输出。构建期间的磁盘写入故障不提供跨目录事务保证。

`kjs dev` 和 `kjs build` 自动注册 Vite 插件。没有 HTML 或 Vite 配置文件的项目可直接使用 `kjs compile`。指定 `--env NAME` 可以选择默认环境，`virtual:kotlin/<环境名>` 可以显式引用另一个有 JS 产物的环境。已有 Vite 工程也可以直接使用 Vite 命令，在配置中手动注册一次插件。`kjs vite` 会沿用已经注册的 `kotlinJs()`。原生 Vite 负责解析应用的本地 JS/TS，`kjs compile` 则为本地脚本输出可由 Node 直接加载的依赖模块。外部 npm 依赖仍需安装。仅由 Vite 插件提供的资源需要通过 Vite 构建。

```ts
import { defineConfig } from "vite"
import { kotlinJs } from "@evil-kt/kjs/vite"

export default defineConfig({ plugins: [kotlinJs({ env: "app" })] })
```

使用 Kotlin 编写 Vite 配置时，令一个独立的 Node 环境匹配 `vite.config.kt`，定义 `fun config(): dynamic`，运行 `kjs vite dev` 或 `kjs vite build`。CLI 会先编译配置，再启动 Vite。开发服务会跟踪配置环境及依赖的 Kotlin 源文件和本地 JS/TS。配置编译失败时保留原服务，修复后重新载入。为配置环境单独指定 `include` 与 `typescript.files`，避免把应用脚本纳入配置的检查范围。配置变更会重启 Vite 并复用应用 Kotlin 编译会话。TS 编辑器需要通过 tsconfig 的 `paths` 指向生成的声明，参考[书架](../examples/kvue-vite/tsconfig.json)。单环境使用 `.kjs/dev`、`.kjs/current` 和 `.kjs-idea`。数组配置使用 `.kjs/modules/<环境名>/{dev,current}` 与 `.kjs-idea/<环境名>`。

## 构建过程

1. [工具链](../src/toolchain.ts) 默认先检查本机 Java 的版本。需要托管 JRE 时按 [toolchain.lock.json](../toolchain.lock.json) 复用缓存或从 Azul 下载并校验。编译器和按需启用的 KSP 引擎从 Maven Central 获取。Kotlin 2.5.0 原生标准库及可选协程包通过项目选定的包管理器获取。应用 KLIB 和插件由 npm 安装。显式添加的 Maven KLIB 仍需提供固定版本和摘要。
2. [TS 前端](../tool/api.mjs) 提取声明、解析 npm 类型，生成 Kotlin 外部入口。遇到双向依赖，先提取独立声明，链接后再用真实类型执行完整检查。
3. [KSP](../tool/ksp.mjs) 调用 `KSPJsMain` 处理组件。[独立编译器](stock-compiler.md)在原版 K2 会话内注册 FIR 符号和作用域，调用 JVM 求值器，复杂调用按配置向 TS 6 工作线程请求帮助。单轮 FIR 完成后，[IR 插件](../compiler/fir/LowerJsMembers.kt)将临时属性和方法调用改写为 JS 操作。
4. Kotlin 后端链接出 ESM 和 `.d.mts`，kjs 根据 [TsType 和泛型签名](../tool/declarations.mjs)补全显式导出的结构类型。TS 检查通过后才替换产物。KVUE 开发构建写入 `.kjs/dev/`，检查和生产构建写入 `.kjs/current/`。组件注册与版本数据只进入开发构建。Vite 解析 Kotlin 导入的 TS 入口，负责浏览器模块、样式、开发服务器和生产产物。
5. `check` 和 `build` 使用整模块缓存。KVUE 开发时使用上述增量编译路径。TS 接口不变时可复用 Kotlin 输出。样式和图片走 Vite 自己的更新机制。

### 工具链排错

先运行 `kjs env` 检查环境与版本，再运行 `kjs setup --env app` 预取并检查实际依赖。保留这两个入口可以分别检查配置和实际取包，当前不新增 `doctor` 命令。

- CLI 要求 Node.js 22.14 或更高版本。系统完全缺少 Node 时 shell 无法启动 CLI。运行 `node --version` 核对安装，IDEA 可通过 `KJS_NODE` 指定可执行文件。
- `auto` 和 `system` 先运行 `$JAVA_HOME/bin/java -version`，启动失败、无法识别版本或低于锁文件中 `versions.runtime` 的要求时，再检查 `PATH` 中的 `java`。当前最低版本为 Java 21。两者均不合格时，`system` 报错，`auto` 使用托管 JRE。若希望在开发机与 CI 上固定使用同一版本，可显式配置 `"runtime": "managed"`。
- Windows 下使用系统 JDK 21 和目录联接。类型推断服务只监听本机回环地址，连接信息和会话凭证保存在用户临时目录中，关闭时删除。请使用仅当前用户可写的临时目录。
- Windows 长命令行会使用 JDK 参数文件。所选 JDK 会按本机编码转换非 ASCII 参数，并检查解码结果是否与原文一致。如果路径中的字符无法无损转换（例如 MS932 会把 `¥` 转成反斜杠），编译会在启动前报错。此时请改用该编码可原样表示的路径。
- 从旧分支切换后，如果随仓的标准库报版本不兼容，用 `git ls-files --eol compiler/stdlib toolchain.lock.json` 检查换行。若出现 `w/crlf` 和 `eol=lf`，请在保留本地修改的前提下，用全新检出或编辑器将这些文件重新保存为 LF，再执行 `npm run build:cli` 和 `node scripts/prepare-stdlib.mjs`。标准库的源码摘要包含这些文件的原始字节。
- Kotlin 2.5.0 最低语言与 API 级别为 2.2，2.4.21 最低为 2.0。优先使用当前编译器的稳定版本。API 级别不得高于语言级别。KSP 与编译器插件按包声明的版本校验，KLIB 还需满足 ABI 要求。
- 缓存缺失或校验失败时，核对 `KJS_CACHE` 后用同一缓存联网执行 `kjs setup`。镜像拒绝认证时检查包管理器的 `@evil-kt` 作用域和读取权限。不要把认证信息贴入日志。恢复后执行 `kjs compile`，IDEA 中执行 `Tools → Sync kjs Project`。

`KJS_CACHE` 可更改工具缓存位置，默认 `~/.cache/kjs/v1`。`kjs setup` 可预取依赖和编译插件。依赖齐备后，传 `--offline` 或设置 `KJS_OFFLINE=1` 可禁止工具下载。npm 自身的离线安装另用 `npm ci --offline`。传 `--force` 可跳过应用编译缓存。

## 测试和交付

| 命令 | 验证内容 |
| --- | --- |
| `npm test` | 类型推断、混编、跨语言调用、Vue 组件热更新与状态保留、失败后保留旧产物 |
| `npm run test:integration` | 串行运行 integration 目录里的所有测试，包括打包、脱离仓库安装及 Vite 开发服务器。IDEA 验证单独运行 |
| `npm run test:fir-types` | 验证 FIR 结构赋值、泛型、可空合并、KLIB 恢复、签名冲突和公开声明 |
| `npm run test:klib` | 独立 npm 包、跨进程类型恢复、断开 TS 服务后的编译、再导出和两版 Kotlin |
| `npm run test:idea:klib` | 用全新消费端检查二进制声明的字段、期望键、泛型实例、可空类型和错误提示 |
| `npm run pack:klib` | 生成 Kotlin 和 TypeScript 两个独立消费端并刷新本地业务包 |
| `npm run test:dts` | TS 6 严格检查、原始错误、Node 执行、跨库再导出、IDEA 反向声明和 Vite 开发构建 |
| `npm run test:types` | JVM 与 TS 6 的定向和组合对照、CLI 与 JS 运行、错误及回退策略 |
| `npm run test:diagnostics` / `npm run test:idea:diagnostics` | 验证 CLI 与 IDEA 的字段路径、两端结构差异、原生标记范围和纠错恢复 |
| `npm run test:snapshots` | 检查实际文件版本、TS 推断会话隔离、声明变更和 Vite 错误恢复 |
| `npm run bench:snapshots` | 每组 160 次 TS 6 回退，检查输出和快照复用，见[对照方法](../benchmarks/ts-snapshots/README.md) |
| `npm run test:imports` | 从 Kotlin 发现本地 JS/TS、npm 和 Node 导入，检查多入口执行、同名导出、别名、诊断和失效 |
| `npm run test:bindings` | 绑定插件、泛型调用、IR 求值顺序、真实 SFC、增量变更和跨包渲染 |
| `npm run test:idea:bindings` | 验证 `BookCard.vue` 默认导入、具名参数建议、回调类型与错误诊断 |
| `npm run test:idea:types` | 期望键、Vue、异形数组、501 个候选的按需展开和三种策略切换 |
| `npm run bench:vue` | 重新生成 Vue 的逐项调用和类型测量报告 |
| `npm run test:vue` | 用正式插件复核离线调用、错误输入、成员展开和真实 Vue 运行结果 |
| `npm run bench:types` / `npm run bench:coverage` | 单次求值耗时和四个工程的首轮 FIR 调用分布 |
| `npm run pack:types` | 生成 `release/type-system-starter.tar.gz`，带本地 kjs 包与锁文件 |
| `npm run test:environments` | 验证双版本、独立 TS 运行、空平台检查和 Kotlin 编写的 Vite 配置 |
| `npm run test:install` | 验证直接安装、重复安装、传递安装和禁用安装脚本 |
| `npm run test:idea:environments` | 验证三个 IDEA 模块、friend 可见性和 DOM 隔离 |
| `npm run test:idea:jso` | 从全新 npm 工程检查三级补全、类型提示、未保存编辑、无效字段和错误写入 |
| `npm run pack:jso` | 生成带两个本地 npm 包的 `release/kvue-jso-starter.tar.gz` |
| `npm run test:vite` | 打包 npm 工具，在仓库外安装并构建 KVUE，检查二次缓存及错误处理 |
| `npm run test:overlay` | 通过真实 Vite 和 WebSocket 检查首次报错、修复、撤销及生产构建失败 |
| `npm run test:idea:overlay` | 通过 Vite 的文件链接端点，检查无界面 IDEA 中选中的 Kotlin 文件和光标位置 |
| `KJS_COLD=1 npm run test:vite` | 使用空工具缓存和新 HOME 下载 JRE、Kotlin、KSP。KVUE 从本地 npm 包安装。模拟的系统 Java 17 只允许查询版本，调用它编译或运行 Gradle、Maven、Webpack 都会使测试失败 |
| `npm run bench:hmr` | 隔离测量开发构建中的文案更新、文件级增量、错误恢复 |
| `npm run bench:shelf` | [书架对照](../benchmarks/kvue-esm/README.md)，对比按模块与按文件输出的生产体积和增量耗时 |
| `npm run bench:shelf:live -- file` | 通过浏览器测量写文件到 Vue 回执的时间，换为 `module` 可测按模块输出 |
| `npm run bench:files` | 对照共享标准库下按模块与按文件生成 JS 的耗时、产物和体积 |
| `npm run test:files:verify` | 验证分文件库、声明和组件热更新，并与独立 K2JS 编译对照 |
| `npm run pack:shelf:files` | 生成含分文件配置和共享运行时的 `release/kvue-vite-files-starter.tar.gz` |
| `npm run pack:shelf:imports` | 生成直接运行 `vite`、`vite build` 的 `release/kvue-vite-imports-starter.tar.gz` |
| `npm run bench:imports:live -- 12 5297 --cross` | 在本机书架测试 Kotlin、TypeScript 及双向依赖热更新 |
| `npm run bench:abi:live -- 12 5312` | 在书架中测量跨文件 ABI 和导入变化，逐次核对重编文件、磁盘产物和浏览器状态 |
| `npm run test:abi:verify` | 在跨包工程和 KVUE 中验证重载选择、依赖传播、声明检查和错误恢复，额外运行独立 K2JS 输出对照 |
| `npm run pack:shelf:tree` | 生成 `release/kvue-vite-tree-starter.tar.gz` |
| `npm run test:tree:verify` | 验证类成员和源码集合变化、TS 导入恢复、过期文件清理和 K2JS 对照 |
| `npm run bench:tree:live -- 12 5321` | 在浏览器核对 4 种变动的文件集合、Vite 更新和草稿状态 |
| `npm run demo:store` | 用 [BookStore](../examples/native-store) 验证 TS 类和原生 Kotlin 对象 |
| `npm run pack:starter -- --store` | 生成带本地 CLI 与锁文件的 `release/native-store-starter.tar.gz` |
| `npm run test:idea:store` | 检查 IDEA 中的类型和值补全、导入、重导出导航及只携带 KLIB 的 npm 包 |
| `npm run test:store` | 验证命名类型、类、JS 访问器、Vite 别名、按文件恢复及独立链接结果 |
| `npm run test:array` | 验证定长数组与可变数组的传参边界、Vue 代理、按文件与共享模式，执行混合操作和大列表对照 |
| `npm run demo:collections` / `npm run idea:collections` | 运行或打开[原生 Map 和 Set 的双向示例](../examples/native-collections) |
| `npm run test:collections` | 原生存储、两万次混合操作、TS 读写、独立 KLIB、Vue 响应式、Vite 生产包及单文件更新 |
| `npm run test:idea:collections` | 在独立 IDEA 中验证集合方法、嵌套图书字段、只读补全及未保存的错误与撤销 |
| `npm run pack:collections` | 生成带本地 CLI 的 `release/native-collections-starter.tar.gz` |
| `npm run test:objects` | 验证属性名、访问器、JSON 和 Kotlin 语义，覆盖 ES2015 和 ES2020 |
| `npm run test:named-klib` | 跨包恢复公开类型与构造器能力 |
| `npm run test:members` | 通过真实 Vite WebSocket 核对方法体、签名、间接依赖、调用方变化和保守回退 |
| `npm run bench:members:live -- 12 5332` | 测量成员级 HMR。追加 `--baseline` 可测量同一版插件关闭筛选时的结果 |
| `npm run test:fir:shared` | 在共享库模式对照常驻编译器与独立 K2JS，验证跨文件变更和错误恢复 |
| `npm run pack:shelf:shared` | 生成含 kjs、KVUE 和共享标准库的 `release/kvue-vite-shared-starter.tar.gz` |
| `npm run test:ir` | 以相同 KLIB 对照原版 K2JS，覆盖页头、封面、连续更新、错误恢复和撤销 |
| `npm run test:fir` | 从同一份 Kotlin 源码独立构建两次，对照常驻 FIR 与常规增量编译，覆盖跨文件调用、类型错误和恢复 |
| `npm run test:coroutines` | 验证协程与 TS 双向调用、跨包声明、Vite 和可选包的生命周期 |
| `npm run test:idea:coroutines` | 在真实 IDEA 中验证等待、回调推断、补全和诊断 |
| `npm run pack:coroutines` | 生成独立的 `release/evil-kt-coroutines-0.0.5-1.10.2.tgz` |
| `npm run test:idea:installed` | 在独立插件目录安装生产 ZIP，直接打开仓外书架并验证 K2、导航和依赖变化 |
| `npm run build:idea` | 生成 `release/kjs-idea-0.0.5.zip`。可以从磁盘安装，或使用 `npx kjs idea` 隔离运行 |
| `npm run idea:shelf` | 在隔离 IDEA 中打开书架源码 |
| `npm run idea:references` | 打开 Kotlin、JS、TS 与 Vue 的属性重构示例 |
| `npm run test:idea:references` | 在临时项目验证原生导航、查找、重命名、撤销与重做 |
| `npm run test:idea:live` / `npm run test:idea:live:module` | 真实 IDEA 里的未保存 Kotlin 导出、TS 代码补全和类型检查，覆盖两种输出模式 |
| `npm run test:idea:live:save` | 验证保存后重新同步并继续编辑 |
| `npm run bench:idea:live -- 8` | 采集编辑到内存声明、原生补全、诊断和编辑器自动标红的耗时 |
| `npm run pack:references` | 生成可独立安装的 `release/idea-references-starter.tar.gz` |
| `npm run test:idea:shelf` | 在仓库外安装打包后的 npm 依赖，在禁用 Gradle 的真实 IDEA 中打开清单，执行工程模型、诊断、补全和反向 TS 检查 |
| `npm run pack:kvue` | 生成 `examples/kvue-vite/vendor/icecreamqaq-kvue-0.0.2.tgz` |
| `npm run pack:starter` | 生成 `release/evil-kt-kjs-0.0.5.tgz` 和 `release/kvue-vite-starter.tar.gz` |

[早期实验](../EXPERIMENTS.md)保留了静态转换、CLI FIR 和旧版 IDEA 补全实验。之前的 Gradle 工程仅保留作历史参考。上面的新插件、书架导入、验收和应用构建均可独立运行。
