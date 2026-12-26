# 用原版 Kotlin/JS 编译 native-store

本仓库的 CLI、Vite 和标准库制包使用官方 Kotlin 编译器 JAR。IDEA 使用安装中自带的 K2。kjs 通过 FIR 插件和 JS 后端驱动接入。编译器和标准库有各自的版本约束，kjs 仍会从锁定的源码构建带原生集合支持的标准库。这些变化尚未发布到 npm 的 0.0.3 版本。

## 从实验版迁移

- 移除命令行参数 `--stock` 和环境变量 `KJS_STOCK_COMPILER`。CLI 仍接受旧参数，环境变量即使取值为 `0` 也不会切换实现。
- 无需修改 `kotlin.json`。重启 Vite 和 IDEA 的测试实例即可载入新插件。旧的覆盖类缓存不再参与类路径。新的插件缓存按 Kotlin 版本和源文件内容计算。
- 编译失败会保留诊断。Vite 可以继续提供上一次成功的模块。常驻状态失效时使用同一驱动重新编译，不会加载替换过的 Kotlin 类。

| 场景 | Kotlin 2.5.0 | Kotlin 2.4.21 |
| --- | --- | --- |
| 独立检查、生成 KLIB 与 JS | 默认版本 | 独立 LightTree 与 JS 驱动适配，覆盖结构诊断、自动导出、Promise、回调和多环境 KLIB 失效 |
| Vite 常驻 FIR 与 IR、单文件增量 | 支持 | 走常规构建，未启用常驻后端 |
| 原生集合、共享 `@evil-kt/stdlib` | 支持 | 使用对应的上游标准库 |
| IDEA | 以 [IDEA 2026.3 插件](stock-idea.md)的内置 K2 为准 | 选择 CLI 版本不会替换 IDE 的 K2 |

编译器内部 API 随版本变化。升级时需重新核对阶段顺序、签名、诊断和 KLIB 布局。

## 复现

在仓库根目录执行

```sh
npm run build:cli
node bin/kjs.mjs check examples/native-store --force
node bin/kjs.mjs compile examples/native-store --force
node examples/native-store/run.mjs
```

运行结果应为 `[{"id":4,"title":"KJS"}]`。[Main.kt](../examples/native-store/src/Main.kt) 同时检查列表、行对象及构造器的实际行为。[consumer.ts](../examples/native-store/src/consumer.ts) 让 TS 6 校验生成的声明是否拒绝写入 `id`、遗漏 `title` 和读取 `email`。

## 验收

```sh
npm test
npm run test:integration
npm run test:store:stock
npm run test:idea:store
npm run test:idea:stock
```

要检查真实 npm 安装，可在仓库根目录执行以下命令。测试会验证归档摘要，在仓外临时目录安装候选包，运行 `native-store` 并通过 Vite 测试书架的首次编译失败、修复和撤销。

```sh
npm run pack:npm
KJS_TEST_CLI_ARCHIVE="$PWD/release/npm/evil-kt-kjs-$(node -p 'require("./package.json").version').tgz" \
  node --test --test-concurrency=1 integration/stock-compiler.test.mjs integration/overlay.test.mjs
```

- [产物对照](../integration/stock-compiler.test.mjs)在两个独立进程中分别运行默认命令和历史参数，核对 `Main.mjs`、完整 `.d.mts`、源码映射与 KLIB 投影索引。哈希取自 [c74de36](https://github.com/evil-kt/kjs/commit/c74de36)，覆盖确定性内容。负例把键改成 `email`，要求在 `Main.kt` 第 45 行第 35 列报告 TS2345。更改示例时需解释基线差异。
- JVM 类加载日志须显示类型检查、作用域、KLIB 写入、导出、协程和 JS 代码生成来自官方 `kotlin-compiler-embeddable`。npm 包检查拒绝覆盖层，KLIB 检查拒绝泄漏临时视图。
- [外部类与赋值](../integration/native-store.test.mjs)覆盖构造器作为值、重导出、继承、默认泛型、不同 getter/setter 类型和只读属性。`is Store<*>` 使用真实构造器。对纯接口、仅导出的类型及 `Store<Book>` 的运行时检查由 K2 拒绝。
- [跨包测试](../integration/named-klib.test.mjs)移除生产方源码、声明文件及生成的 Kotlin 模块 JS 后，再让消费方通过 KLIB 取得类型、调用和构造信息。原始 JS 模型包与标准库仍提供运行时代码。
- [Vite 验证](../integration/store-vite.test.mjs)复用示例源码，在临时工程选择 `platform: "browser"` 和 `output: { "type": "library" }`，由 Vite 直接导入 `Main.kt`。引入错误键后，上次可运行的模块仍在。修复时复用 FIR 和 IR，只替换 `Main.mjs`，与冷编译对照。原始示例的 `kotlin.json` 会输出到 `dist` 并保留 KLIB，按[现有工程规则](../tool/project.mjs)不会进入浏览器常驻模式。

## 编译链路

1. [绑定生成](../tool/api.mjs)保留 KSP 所用的原始声明。独立编译阶段为具名类型提供真正的 Kotlin 类型别名，为有值的类型额外保留带 `@JsName` 的内部 JS 导入。IDEA 只需要视图符号。
2. [输入阶段](../compiler/cli/ImportPhase.kt)通过对应版本的 LightTree 和 FIR API 构造会话。在解析类型之前处理文件别名、能在本地展开的默认类型参数和 Kotlin 可表达的容器、可空与函数别名。保留原始源文件和位置。
3. [声明](../compiler/fir/EditorDeclarations.kt)、[作用域](../compiler/fir/EditorViews.kt)与[结构兼容性](../compiler/fir/EditorSupertypes.kt)在 FIR Session 内生效。普通数据类仅按明确可见的读写属性参与匹配。`Store` 的伴生对象持有静态操作，实例按具体类型参数推断。[ImportViews](../compiler/fir/ImportViews.kt)在解析函数体之前为外部变量、显式 `@JsView` 形参和泛型上界恢复视图。
4. [独立入口](../compiler/cli/Standalone.kt)使用原版 K2 的编译阶段，过滤 kjs 自有的临时声明文件，保留其他插件的输入。[IR 转换](../compiler/fir/LowerJsMembers.kt)从选中的 FIR 声明恢复操作和插件重载，将构造、属性、调用及 `is` 降到真实 JS 引用。[类型擦除](../compiler/fir/EraseViews.kt)清理临时父类型和覆盖关系，公开的 KLIB 保留 `jsinfer` 与 `@JsView`，供下游通过投影索引恢复类型。
5. [JS 后端驱动](../compiler/backend/JsDriver.kt)复用原版 Kotlin 的 IR 加载、Lowering 和 JS 输出。开发服务器通过 [Frontend](../compiler/cli/Frontend.kt) 在常驻进程里复用相同的解析与文件选择规则，保留下一轮需要的 FIR。源码仓库直接[构建运行时](../scripts/prepare-stdlib.mjs)，npm 安装的 CLI 使用包内运行时锁。

## JS 后端阶段

[JsPipeline](../compiler/backend/JsPipeline.kt)在每次链接时创建自己的阶段状态，按 Kotlin 2.5.0 的阶段名称检查导出标记、挂起函数桥接和 Continuation 注入的顺序。应用冷编译、常驻初始化、增量更新、对照编译及标准库制包使用同一个阶段序列，保留原版阶段编号。kjs 在收集导出前、生成挂起函数桥接后和输出 JS 前提供三个转换入口。常驻编译对脏文件调用转换，沿用已有的依赖 IR 和输出缓存。

设置 `KJS_BACKEND_TRACE` 为可写文件路径时，驱动追加三列记录，依次为构建模式、转换入口和源文件。记录可能包含本地路径。[Vite 测试](../integration/store-vite.test.mjs)检查同一源文件在各轮的顺序和次数，并验证前端拒绝的修改不会进入后端。[独立编译对照](../integration/stock-compiler.test.mjs)还检查业务 JS 的源映射及运行时的编译器类来源。

```sh
npm run test:files:verify
npm run test:ir
npm run test:fir
```

## 集合与二进制属性

[集合存储信息](../compiler/fir/StorageEvidence.kt)在 JS 调用边界检查 K2 已解析的类型和来源。嵌套的标准集合工厂、不可变局部变量、直接返回参数的泛型函数与可空分支可以保留存储信息。只有所有非空分支都有原生存储证据时才允许恢复。显式声明、可变局部别名、展开参数和无法追踪的来源保留 K2 当前的保证。推导结果在 FIR2IR 之前进入 KLIB 元数据。数组别名还要检查参数、返回值、初始化与赋值，防止定长数组获得扩容能力。

[KLIB 属性作用域](../compiler/fir/KlibPropertyViews.kt)在反序列化类时为带有 `@JsView` 的属性安装作用域。查询成员时按消费方 FIR 会话恢复返回类型，并用 K2 的替换符号保留真实 getter 与 setter。原始声明和生产方归档保持不变。IDEA 的二进制库会话由 `llFirSessionConfigurator` 接入相同逻辑。

```sh
node --test integration/collection-types.test.mjs integration/array-boundary.test.mjs integration/named-klib.test.mjs
node --test --test-name-pattern="aliased signature" integration/klib.test.mjs
npm run test:idea:collections
npm run test:idea:store
```

## 适配范围

| 范围 | 目前的边界 |
| --- | --- |
| 协程与 JS 导出 | 已按稳定的入口模块名隔离依赖自动导出，版本适配保留 Kotlin 2.4.21 和 2.5.0 的阶段顺序。原版应用和标准库共用[协程 IR 转换](coroutines.md)，检查 JS 实参、挂起函数标记及 Promise 完成时序。 |
| 结构与别名 | 复用 IDEA 的有界结构视图，泛型默认值限于能用 Kotlin 类型表达的形式。复杂别名、继承和可选属性仍需扩大覆盖。 |
| JS 优化与运行时生产 | [对象字面量](interop-round.md)由 Kotlin 原生 `@JsFun` 内联器生成，特殊键和动态输入保留帮助函数。标准库通过[虚拟消费模块](shared-stdlib.md#构建原理)制包。两者均使用原版 JS 后端。 |

## KVUE 书架增量对照

在同一台 macOS arm64 主机上，分别用 [c74de36](https://github.com/evil-kt/kjs/commit/c74de36) 的默认编译器和移除覆盖层后的实现运行 `node scripts/bench-shelf.mjs 20 --updates-only`。第二轮交换先后顺序。两轮各自去掉预热样本，每个版本、模式与编辑类型合计 40 次。使用 Node 24.24.0 和 Kotlin 2.5.0。单位为毫秒。

| JS 输出 | 修改内容 | 旧版中位数 | 新版中位数 | 旧版 P90 | 新版 P90 |
| --- | --- | ---: | ---: | ---: | ---: |
| 单文件 | 页头文字 | 19 | 16 | 22 | 19 |
| 单文件 | 页头逻辑 | 69 | 64 | 90 | 86 |
| 单文件 | 封面逻辑 | 70.5 | 68 | 84 | 85 |
| 整模块 | 页头文字 | 19 | 16 | 23 | 18 |
| 整模块 | 页头逻辑 | 89.5 | 82 | 113 | 95 |
| 整模块 | 封面逻辑 | 86 | 83 | 105 | 92 |

[脚本](../scripts/bench-shelf.mjs)测量开发会话完成构建的时间，排除浏览器渲染和生产打包。单文件模式每次只改写对应组件的 JS。两种模式都验证了编译失败时保留上次结果和修复后恢复更新。测试期间另有集成测试运行，新版单文件页头逻辑的最大样本为 167 ms。数据可用于观察量级和波动，不能保证固定延迟。
