# 在 IDEA 中使用带结构信息的 jsinfer

在本机 IntelliJ IDEA 2026.3（263.7307.200）中，使用 [records](../../../examples/klib/records/src/Records.kt) 和 [lookup](../../../examples/klib/lookup/src/Lookup.kt) 的原始 Kotlin 源码独立制包，打开原来的 [Consumer.kt](../../../examples/klib/consumer/src/Consumer.kt)。两个包各自只有 `package.json` 和一份 KLIB。消费者没有上游源码、生成的 Kotlin 接口或额外的 TS 声明。

## 如何使用

在已装好项目依赖的 kjs 仓库根目录运行。首次需要准备编译器及 JRE。macOS 默认从 `~/Applications/IntelliJ IDEA.app/Contents` 读取 IDEA。其他位置请将 `IDEA_HOME` 指向包含 `plugins/Kotlin` 和 `jbr` 的安装根目录。

```sh
npm run idea:fir-klib
```

该命令是 `npm run idea:klib` 的兼容别名。它准备独立 IDEA 和双包消费端，保留同版本示例的编辑。仅准备文件时追加 `-- --prepare`。

也可运行 `npm run pack:klib` 生成 `release/klib-starter.tar.gz`，在解压后的 `klib-consumer` 中执行以下命令。

```sh
npm ci
npm run demo
npx kjs idea
```

`npx kjs idea` 和仓库脚本使用相同的启动器。压缩包中不含 JetBrains IDE 或修改后的 JAR。

## 实际验证

```sh
npm run test:idea:fir-klib
npm run pack:fir-klib
```

第一条命令启动真实无界面 IDEA，在干净的临时工程中导入 `kotlin.json`。测试禁用 Gradle，移开所有 `.d.ts`、`.d.mts`、`.d.cts`，本机共 558 份。使用 K2 Analysis API 读取类型和错误，通过 `CompletionService` 检查未保存编辑的候选和类型文字。原有 [13 个位置](../../../idea/test/ShelfStarter.kt)和[新增 5 个位置](../../../idea/test/ShelfStarter.kt)都通过。第二条命令在 CLI 运行相同示例，成功后才保存新压缩包。实际输出 `Ada/4 KJS/7`。

| 输入或操作 | 实测 |
|---|---|
| `user`、`badge`、`wrapped`、`selected` | K2 读取的分类器均为 `dev.kjs.jsinfer`，作用域随接收者变化 |
| `user.` 和 `badge.` | 分别只有 `meta, name` 和 `code, meta, note`。`note` 为 `String?` |
| `wrapped.profile.meta.`、`field(user, "meta").` | 都只有 `rank: Int` |
| `example.lookup.badge("gold").meta.` | `rank: String` |
| `describe(record("…" to ""))` | 提示期望键 `meta, name`，嵌套到 `meta` 后提示 `rank` |
| `listOf(user)[0].meta.` | `rank: Int` |
| `(if (direct > 0) user else null)?.` | `meta, name`，判空后可访问嵌套字段 |
| 临时对象的键从 `first` 改到 `second` | 两次补全分别只出现当次的键，期间没有重启推断会话 |
| `(if (direct > 0) user else badge).` | 仅出现共同的 `meta` |
| 给含 `name` 的变量赋值 | `user` 通过，`badge` 缺少 `name` 被拒绝 |
| `email`、错误的泛型键、给 `rank` 写字符串、修改 `code`、非安全访问 `note` | 分别产生未解析成员、TS2345、类型不匹配、只读和可空性诊断 |

测试还断言三个回调均实际参与检查，入口没有额外 Kotlin 文件或投影类，调用路由只有 JVM 本地求值和缓存。`npm run test:idea:klib` 是相同检查的主入口。

## 三个修改点及插件适配

- [正式启动器](../../../tool/idea-launch.mjs)通过[沙箱工具](../../../tool/idea-home.mjs)在 kjs 缓存目录链接原安装文件，只重写两个 Kotlin JAR 的副本。它覆盖 `TypeCheckerState.customIsSubtypeOf`、`ScopeUtilsKt.classScope` 和 `ConeInferenceContext.unionTypeAttributes`。IDE 配置和索引同样隔离。
- Kotlin 插件的类加载器无法直接解析 kjs 插件类。[补丁](../../../compiler/overlay/Overlay.kt)通过 JDK 的 `MethodHandle` 调用[kjs 插件](../../../idea/src/IdeaHooks.kt)，K2 侧只存弱引用。插件未注册或句柄已释放时返回 K2 原结果。
- CLI 和 IDEA 共用正式的 [TsType](../../../compiler/fir/TypeModel.kt)、[TsView](../../../compiler/fir/TsView.kt) 和 [KLIB v2](../../../docs/klib-projections.md)。二进制注解关联当前模块或其依赖的结构记录。Kotlin 端共用单个 `dev.kjs.jsinfer` 类型。
- IDEA 的库会话可能只携带类型注解。使用方从 [类型注解](../../../compiler/fir/TsView.kt) 和依赖索引中恢复接收者的视图，无需生产模块的项目服务或源码。
- [补全贡献器](../../../idea/src/ProjectCompletion.kt)从实际接收者的作用域取得字段。对于宽对象、方法和运算符，它先读取现有类型表中的概要，避免补全强制展开无关字段。

## 限制

这套启动器依赖 K2 内部 API。本机验证了 macOS arm64、IDEA 2026.3 和 IU-263.7307.200。长期多项目使用和动态卸载仍需复核。结构不匹配有时会把两侧均显示成 `jsinfer`。复杂递归身份、重载签名和公开 TS 声明仍有[已知限制](../README.md)。
