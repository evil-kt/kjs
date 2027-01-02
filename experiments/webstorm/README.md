# WebStorm 插件预览版

**kjs for Vue (Preview)** 在保留 WebStorm 原生 Vue 支持的同时，为 `.kt` 和 Vue 单文件组件里的 Kotlin 提供编辑辅助。插件 ID 为 `com.evil-kt.kjs.webstorm`，版本跟随仓库根目录的 `package.json`。

## 试用

1. 从 [GitHub Releases](https://github.com/evil-kt/kjs/releases) 中选择提供 WebStorm 附件的版本，下载 `kjs-webstorm-<版本>.zip` 和同名 `.sha256`。如果装过 `dev.kjs.vue` 或 `dev.kjs.webstorm` 试用版，请先卸载旧版。在 WebStorm 2026.3 的 **Settings → Plugins → Install Plugin from Disk** 选择 ZIP，按提示重启。保留内置 JavaScript 和 Vue.js 插件。这个插件独占 Kotlin PSI，不能和官方 Kotlin、KSharp、独立 evil-kt 宿主或 kjs IDEA 插件同时加载。
2. 打开已安装依赖并包含 `kotlin.json` 的工程。分析会运行工程本地的 kjs 和 KVUE 脚本，请只信任来源可靠的工程及其 npm 依赖。需要 Node.js 22.14+，可用 `KJS_NODE` 指定可执行文件。
3. 直接打开 `.vue` 文件。受信任工程中，唯一的顶层内联 `<script>` 或 `<script setup>` 使用 `lang="kotlin"` 或 `lang="kjs"` 时会自动启动分析。在编辑器里更改 `lang` 即可切换，无需保存。普通 JS、TS、外部 `src` 和多脚本组件不启动 kjs。独立 `.kt` 文件仍通过 **Tools → Enable kjs Preview for This File** 启用。
4. 在 [Users.vue](src/test/resources/Users.vue) 的 `{{ user.name }}` 中连续退格删掉 `name`，把光标留在点号后。开启自动补全时应弹出 `id`、`name` 和 `nickname`，也可以立即执行 **Code → Code Completion → Basic**。选择 `nickname`，检查模板其余部分保持不变。用 **Go to Declaration** 跳到脚本中的属性。把字段改成 `unknown` 后应只标出错误的字段，撤销后错误消失。
5. 检查模板和脚本的底色是否与周围一致。`import`、`data` 和 `by` 应使用主题的关键字颜色。`query`、`users`、`choose` 应能解析到脚本中的声明，`it.name` 和 `user.name` 应使用相同的属性颜色。若写成 `:title="user.unknown"`，仍应看到 Kotlin 的未解析属性提示。
6. 在 `var query by ref("")` 或 `var selected by ref<String?>(null)` 的 `ref` 上执行 **Go to Declaration**。macOS 默认可用 **⌘ + 单击** 或 **⌘B**。目标是当前工程安装的 `@vue/reactivity/dist/reactivity.d.ts` 中的 `ref` 声明。首次启用时，TypeScript 声明位置会在 Kotlin 分析完成后异步加载。
7. 打开 [Labels.vue](src/test/resources/Labels.vue)。模板里的 `titleCase(label.title)` 通过 `import npm.vue.capitalize as titleCase` 引用 Vue 函数。跳转应定位到 `@vue/shared/dist/shared.d.ts` 中的 `capitalize`。删除导入后，模板中的 `titleCase` 应报未解析引用。

试用工程使用本仓库构建的 kjs 与 KVUE 的 `feature/kotlin-sfc-editor` 本地 npm 包。Vue 编辑依赖 [嵌入文档接口](../../docs/embedded-kotlin.md) 和 KVUE 的 `embeddedKotlin` 提供者，构建使用 [虚拟 Kotlin 源文件](../../docs/binding-plugins.md#虚拟-kotlin-源文件)。确认项目已安装共享的 `@evil-kt/stdlib`，仅凭版本号 0.0.8 和 0.0.3 无法确认具备这些能力。

## 复用边界

| 部分 | 本次做法 |
| --- | --- |
| WebStorm | 用[独立入口](src/main/resources/META-INF/plugin.xml)注册 Kotlin 语法、高亮和编辑扩展。保留 [Vue 插件](https://www.jetbrains.com/help/webstorm/vue-js.html)的文件类型和解析器。 |
| Kotlin 前端 | [仓内源码](vendor/kotlin/README.md)复用 KSharp 适配过的 Kotlin 2.5.0 PSI、FIR 和编辑器实现。在[元数据会话](src/main/kotlin/MetadataFrontend.kt)中加载 Kotlin/JS KLIB，按 FIR 接收者类型查公开属性，按解析后的符号找同文件声明。构建和运行均不依赖 KSharp 工作树、Rider 或 .NET。 |
| kjs 和 KVUE | [Node 入口](src/main/resources/project.mjs)调用项目本地的工程解析器和适配器。[区间映射](src/main/kotlin/Projection.kt)保持编辑器内的原始顺序，只在分析副本中把脚本放到模板表达式前。生成的前后缀不参与跳转和诊断定位。 |
| 高亮 | [编辑器高亮](src/main/kotlin/Highlighting.kt)按 Kotlin 语法和 FIR 解析出的符号使用主题配色。脚本头部的导入单独解析。仅在已启用预览且由 KVUE 映射的 Kotlin 片段内，过滤重复的 JS 符号着色、未解析引用和弃用提示。`<template expressions="js">` 保留原生 JS 检查。 |
| 库函数跳转 | FIR 从库函数读取 `@JsSignature("typeof import('vue').ref")` 这类具名导出契约。[声明解析器](src/main/resources/declarations.mjs)复用项目本地的 kjs 和 TypeScript 配置，按源文件目录解析 npm 包并跟随重导出。导入别名保持相同的跳转目标，同文件声明优先。 |
| npm 具名导入 | 对当前草稿中的 `import npm.…`，插件复用 kjs 的 `discoverImports` 和 `projectApi` 生成内存中的 Kotlin 声明及跳转位置。Kotlin 编译器负责别名与作用域解析。生成文件的诊断不会映射到组件正文。 |
| 编辑事务 | [文档监听](src/main/kotlin/Documents.kt)跟踪已打开的 Vue 文件，通过 WebStorm 的 Vue 语法树判断脚本语言。恢复编辑器或授予项目信任后会检查已打开的文件，关闭文件或撤销信任会取消分析。草稿通过标准输入给 Node。只编辑成员名时，[补全](src/main/kotlin/Editor.kt)可以沿用该接收者的属性列表。导航和诊断始终要求分析结果与当前文档版本一致。 |

每次停顿约 200 毫秒后，插件启动 Node 并新建 FIR 会话。首次启用、改动接收者或修改声明后，补全可能需要等待本轮分析。若文档版本和光标位置保持不变，插件会按 WebStorm 的自动补全设置请求新候选。

具名导出按文件批量查询，结果在本次预览中复用。更新依赖或修改 TypeScript 解析配置后，关闭并重新打开 Vue 文件即可刷新。查询失败或目标标识符已变化时，插件保留 Kotlin 编辑功能，跳过该外部目标。

这是以单文件 Kotlin 分析和公开属性补全为主的实验。TypeScript 检查器用于解析库声明和显式的 npm 具名导入。尚未接入 npm 星号导入、完整 JS 平台检查、npm 动态类型推断、KSP 生成声明、通用跨文件引用或重构。包含这些用法的工程可能误报或漏报。以 kjs CLI 的构建结果为准。

## 构建与验证

从 kjs 仓库根目录运行。示例使用 macOS、Gradle 9.7.1、JDK 25 和 WebStorm 2026.3。Linux 上把 `WS` 设为包含 `product-info.json` 的解压目录。

```sh
WS="$HOME/Applications/WebStorm.app/Contents"
gradle -p experiments/webstorm -PwebstormHome="$WS" clean buildPlugin
node scripts/webstorm-release.mjs
```

Gradle 直接编译本仓库的 Kotlin 前端适配代码，验证两个 Kotlin 上游 JAR 的 SHA-256，再根据插件入口、反射入口和字节码引用生成精简的 `fir.jar`。运行打包检查后，ZIP 和 SHA-256 文件位于仓库根目录下的 `release/`。

完整测试需要已安装配套 kjs 和 KVUE 的受信任浏览器工程。测试夹具只复制清单并链接该工程的 `node_modules`，在临时目录编辑仓内的测试样例。

```sh
SAMPLE="$HOME/IdeaProjects/KDTK/KVUE-SFC-Playground"
gradle -p experiments/webstorm \
  -PwebstormHome="$WS" -PkjsSample="$SAMPLE" test
```

[发布工作流](../../.github/workflows/npm-release.yml)使用同次构建的 CLI 和标准库，在独立工程运行 4 项冒烟测试，覆盖 Kotlin PSI 和高亮、Vue 脚本检测、属性补全和 TypeScript 重导出。随后用 JetBrains Plugin Verifier 检查 WebStorm 2026.3 兼容性。GitHub 发行包的 ID 含产品名，验证时仅排除 Marketplace 的 `TemplateWordInPluginId` 命名检查。只有结果为 `Compatible` 且归档结构与插件 ID 校验通过，才会上传构件。默认验证模式可以从 Actions 的 `webstorm-plugin-<版本>` 下载。

[WebStorm 平台测试](src/test/kotlin/WebStormTest.kt)在 WS-263.7307.202 上通过，使用 263.7307.200 平台测试框架。验证了 Kotlin PSI 和高亮、独立 `.kt` 属性补全、Vue 脚本与模板共用同一 Kotlin 注入、从插值跳转、未保存改名后的补全和精确写回、错误定位、编辑器撤销及普通 TS Vue 文件保留原有处理。补全回归覆盖首次分析期间输入点号、连续退格后立即补全、自动弹窗、改动声明后刷新候选和光标移走后取消弹窗。尚未完成桌面版从磁盘安装后的人工验收。
