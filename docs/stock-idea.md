# 原版 IDEA 与 npm 编辑器插件实验

这份实验针对 IntelliJ IDEA 2026.3 和自带的 Kotlin K2 插件。测试使用原始安装目录、隔离的用户配置和一个 kjs 插件。无需 KVUE 的 IntelliJ 插件，也无需 Gradle。项目继续使用 KVUE 0.0.2 原有的 npm 构件。CLI 和构建使用 kjs 自己的工具链。

## 直接打开目录

需要 Node.js 22.14+、npm 和 IntelliJ IDEA 2026.3。构建插件时可用 `IDEA_HOME` 指向本机 IDEA 安装目录，macOS 上为应用的 `Contents`。

```sh
npm ci
npm run test:idea:installed
```

只制包可运行 `npm run pack:idea:installed`。从磁盘安装 `release/kjs-idea-0.0.4.zip`，解压 `release/kvue-idea-starter.tar.gz`，在 `kvue-idea` 目录执行 `npm ci`，通过 **File → Open** 打开目录。安装及版本选择见[插件说明](../idea/README.md)。书架中的未保存编辑见[验证示例](../examples/kvue-editor/README.md)。仍可用 `npx kjs idea` 在隔离的 IDEA 中打开工程。

[安装测试](../scripts/idea-installed.mjs)把 ZIP 的原始 JAR 放进隔离的用户插件目录。另一个只用于验收的插件通过依赖加载生产插件，调用 IDEA 的目录打开入口。启动环境不设置 `KJS_NODE`、推断套接字或 CLI 安装路径。测试不会手动启动导入器。书架初次导入前没有 `.idea`、生成源码或 Vite 服务。对照项包括独立 npm 包、声明跳转位置、补全、诊断、依赖清单变更和与普通项目的隔离。

[声明定位](../tool/export-locations.mjs)使用 TS 6 生成的声明映射。若本地 TS 文件反向引用 Kotlin，首次导入时按逆序还原临时 Kotlin 类型导入替换，随后将临时声明坐标换算为原始文件内的 UTF-16 偏移。在 TS 引用服务就绪后使用活动文档的定义。旧 CLI 可能缺少声明映射，插件可按唯一顶层 PSI 声明定位。

## 原版 K2 的类型能力

这组符号和作用域也用于[独立编译器实验](stock-compiler.md)。[EditorViews](../compiler/fir/EditorViews.kt) 按 FIR Session 和 `TsView` 建立按需使用的匿名视图符号，用自有作用域交给原有成员查询逻辑。它们不注册成公开 Kotlin 类，也不进入 KLIB、JS 或 TypeScript 声明。对于直接导入的组件值，[IDEA 导入器](../tool/idea.mjs)只在 IDE 的绑定副本中使用私有函数返回值触发 K2 的调用细化，真实构建和 KSP 输入保持原样。

书架中的 `findBook`、`reading`、`select`、TS 回调和成员补全，`jso` 嵌套读写、Vue SFC 组件在变量和泛型容器中的调用都可以单独验证。

```sh
node scripts/idea.mjs test
KJS_TEST_JSO=1 node scripts/idea.mjs test
KJS_TEST_BINDINGS=1 node scripts/idea.mjs test
KJS_TEST_TYPES=1 node scripts/idea.mjs test
```

运行 `npm run test:idea:store` 验证 [native-store](../examples/native-store) 的构造器、泛型别名、结构赋值、未保存导入和跳转。具体规则见[具名类型说明](named-types.md#cli-和-idea-的适配边界)。插件依赖 263 系列的 FIR 与分析 API，尚未验证其他 IDE 版本。

## 项目插件如何贡献语义

示例的[适配包](../examples/kvue-editor/package.json)沿用 `kjs.plugins`。应用的 `kotlin.json` 继续使用已有的 `plugins` 与 `trustedPlugins` 筛选。`plugins: []` 可关闭外部绑定与编辑器插件。项目已安装库、KSP 处理器和编译器插件仍由各自的配置决定。

1. 插件导出 [EditorPlugin](../tool/index.d.mts)，指定关注的类、属性、函数和参数注解。kjs 在后台读取当前环境内的 Kotlin PSI 和 K2 类型。传给 Node 的数据仅包含声明、调用、参数、类型等事实和本次请求有效的锚点。真实 PSI 指针留在 IDEA。
2. [编辑器通道](../tool/editor-plugins.mjs)按模块合并变更，丢弃过期结果。插件的 `editor.project` 可异步返回虚拟 Kotlin 文件、具名实参到真实声明的链接和诊断。显式的 `ctx.invoke` 在独立 JVM 中调用已启用处理器类路径上的 v1 静态 Map 接口。它使用与 IDEA 匹配的 Java 运行时。插件具有用户权限，请只打开可信项目。进程隔离用于分离类与生命周期，不提供权限沙箱。
3. [KVUE 适配器](../examples/kvue-editor/editor.mjs)调用原 npm 包内的 `IdeCodegenBridge` 和 `IdeDiagnosticBridge`，处理属性、事件命名、双向绑定和插槽规则。无需将 KVUE 的代码或注解名写进 kjs 的通用编辑器服务。
4. [K2 扩展](../idea/src/EditorProjections.kt)发布内存声明，遮蔽同一环境对应的 KSP 生成文件。导航回到真实属性，诊断通过 IDEA 的 Annotator 显示。第一次同步仍执行 KSP，连续编辑不重复运行 KSP。未完成的 Kotlin 语法保留上次有效声明。

本原型按环境重新读取事实并合并连续请求。尚未做逐声明增量分析。示例覆盖直接声明的属性和事件，未完整实现继承、复杂泛型、所有 Slot 作用域、外部组件导入、冲突重构或项目向导。编辑器附加诊断不会自动加入 `kjs check`，构建仍由框架原有 KSP 和编译器插件负责。

## 书架验证记录

在 macOS arm64、IntelliJ IDEA 2026.3（263.7307.200）的无界面实例中，对最终实验包运行以下检查。原有隔离启动验收核对了 Kotlin FIR 与 common JAR 在运行前后的 SHA-256。独立安装测试将测试入口放进另一份插件，生产 ZIP 不包含测试入口。启动器还检查了额外安装的 KVUE IDEA 插件和 Kotlin 补丁回调均不存在。

| 场景 | 观察结果 |
| --- | --- |
| 首次导入 | 7 个 Kotlin 文件无错误，6 个组件获得内存声明 |
| 修改 `@Prop` | 新增必填 `isbn` 后原生补全出现 `isbn =`。赋错类型、删除声明和补齐参数会更新诊断 |
| 修改 `@Emit` | 调整回调参数类型后调用处重新检查，`onSaved` 和别名 `onPageSaved` 都能定位到 `saved` |
| 自动标红 | 在编辑器标记中核对 `REQUIRED_PROP`、`BINDING_READ_ONLY`、`BINDING_TARGET`、`SLOT_PLACEMENT` 及修复后清除 |
| 其他回归 | Vue SFC 经过泛型容器仍保留调用能力，`jso` 嵌套属性读写、TS 投影示例、Kotlin 草稿反向声明均通过 |

本轮记录 16 次修改，从写入 IDEA 文档到内存声明发布且索引可用，耗时 223–409 ms，中位数 286 ms，包含 120 ms 编辑合并等待。每次检查书架源码和目标 KSP 文件均未写回，工程模型实例保持不变。计时不含首次导入、后续错误标红及屏幕绘制，不代表大工程性能。缺失必填参数时，原生 K2 可能同时给出重载不匹配和回调参数无法推断的次生诊断。
