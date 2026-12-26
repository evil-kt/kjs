# Vite 直接导入 .kt 与普通 Kotlin 文件热更新

本文记录 0.21.0 的书架实验。从 0.23.0 起，新增普通函数、修改函数签名和调整导入也能增量更新，见[跨文件 ABI 失效](abi-invalidation.md)。

在 kjs 0.21.0-imports.1 的书架模板里，`npm run dev` 调用 `vite`，`npm run build` 调用 `vite build`。常驻 Kotlin 编译器负责检查和生成变更的 ESM。Vite 根据 ESM 导入关系选择接收更新的模块，KVUE 组件工厂或 TypeScript 代码负责应用更新。

## 运行书架

在已安装依赖的仓库根目录运行以下命令。生成的压缩包也可以复制到仓库外单独使用。

```sh
npm run pack:shelf:imports
tar -xzf release/kvue-vite-imports-starter.tar.gz
cd kvue-vite-imports
npm ci
npm run dev
```

模板复用[原书架](../examples/kvue-vite/src)，[替换应用入口并提取普通函数](../scripts/shelf-project.mjs)。[Vite 配置](../examples/kvue-vite/direct/vite.config.ts)注册一次 `kotlinJs()`。模板使用本地 npm 包提供的 KVUE 0.0.2 和 由 kjs 从 npm 获取的共享标准库，KVUE 源码未改动。

[main.ts](../examples/kvue-vite/direct/src/main.ts) 直接导入两个 Kotlin 文件。它也展示了如何让普通 TypeScript 代码接收 Kotlin 模块更新。

```ts
import { createApp } from "vue"
import { bookshelf } from "./App.kt"
import { pageTitle } from "./WindowTitle.kt"

document.title = pageTitle()
createApp(bookshelf()).mount("#app")

if (import.meta.hot) {
  import.meta.hot.accept("./WindowTitle.kt", next => {
    if (next) document.title = next.pageTitle()
  })
}
```

`catalog.ts` 另外从 `./Progress.kt` 导入 `percentage`。Kotlin 通过 `reading` 调用这个 TypeScript 模块，最终又回到 Kotlin 计算进度。首次编译通过独立声明处理双向引用，链接完成后使用真实的 Kotlin 声明检查 TypeScript。

## 接入已有工程

浏览器环境默认启用按文件输出和共享标准库。最小配置如下。

```json
{
  "platform": "browser"
}
```

使用 ESM、ES2015 或更高目标、kjs 编译器插件和声明生成。书架采用默认的 `library` 模式，由 Vite 输出最终产物。`vite.config.ts` 最小配置如下。

```ts
import { defineConfig } from "vite"
import { kotlinJs } from "@evil-kt/kjs/vite"

export default defineConfig({ plugins: [kotlinJs()] })
```

在 TypeScript 中按相对路径直接导入[未隐藏的公开声明](typescript-exports.md#默认导出与主动隐藏)。文件需要匹配一个能输出 JS 的 Kotlin 环境，多个环境同时匹配时用 `kotlinJs({ env: "app" })` 指定归属。`./App.kt`、`virtual:kotlin` 和 `virtual:kotlin/<环境名>` 可以混用。同一环境的三个入口会得到同一份函数和模块状态。

## 独立 TypeScript 检查

`kjs check` 自动使用当轮声明。独立 TypeScript 6 项目在第一次执行 `tsc` 前运行 `npx kjs types`，它在 `.kjs/ts` 内准备各环境的声明，并打印相对项目根目录的配置片段。它不会改写用户配置、发布到 `output.dir` 或启动 Vite。调用方由紧接着运行的 `tsc` 诊断。

把打印的选项一次性合并进使用 Kotlin 的 `tsconfig.json`。如果根配置只列出项目引用，把选项放在实际编译应用的 `tsconfig.app.json`。保留原有的 `types`、路径别名和其他设置，在已有的 `paths` 和 `rootDirs` 中逐项加入下面的映射。单环境 `app` 示例为

```json
{
  "compilerOptions": {
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "allowArbitraryExtensions": true,
    "rootDirs": [".", "./.kjs/ts/app/current/kt"],
    "paths": {
      "@/*": ["./src/*"],
      "virtual:kotlin": ["./.kjs/ts/app/current/app.d.mts"],
      "virtual:kotlin/app": ["./.kjs/ts/app/current/app.d.mts"]
    }
  }
}
```

`rootDirs` 让 `./Book.kt` 解析到声明镜像 `kt/src/Book.d.kt.ts`，需要默认分文件模式。多环境中按输出追加 `virtual:kotlin/<环境名>` 和对应镜像。相同源码属于多个环境时，仅把当前 TS 工程所需环境的镜像加入 `rootDirs`。`kjs types --env app` 只准备该环境及其依赖。环境或输出名变化时同步更新映射。避免在这些路径后追加旧开发缓存，防止已删除的符号重新出现。

把配置提交到仓库，忽略 `.kjs`。每轮检查或生产构建都先执行声明准备，确保移动、删除和修改后的声明及时生效。两种常见脚本分别为

```sh
kjs types && tsc --noEmit
kjs types && tsc -b && vite build
```

## 依赖和热替换

- 开发模式从 [Kotlin 的 JS 增量缓存](../compiler/dev/FileEmitter.kt) 获取源文件和实现模块的对应关系。生产编译使用 [Kotlin JS 后端命名规则](../compiler/fir/JsFileIndex.kt)，支持不同包的同名文件和 `@file:JsFileName`。`kt-modules.json` 只记录能够公开导入的源码和实际生成的 `.export.mjs`。编译器内部的符号名不会成为 TS 接口。
- [常驻编译器](../compiler/dev/Incremental.kt) 允许普通顶层函数和成员函数修改实现。块函数体和显式返回类型的表达式可以走单文件路径。对于省略返回类型的非重载顶层函数，[FIR](../compiler/dev/FirWorkspace.kt) 还会复核常用基本类型、`String` 和 `Unit` 的推断结果。返回类型变化会重建声明。没有 KVUE 或 KSP 的浏览器库也能使用这条路径。
- [Vite 插件](../tool/vite.mjs) 把变更的实现模块交回 Vite。Vite 沿实际导入关系向上查找 `import.meta.hot.accept`。插件无需维护普通函数的调用者列表。未加载的模块没有浏览器更新，缺少接收方时 Vite 可按默认行为刷新页面。
- 接收组件更新的是导入实现模块的 KSP 工厂。这样同一函数影响父子组件时，工厂仍然保存原来的 Vue 组件定义。[Vue 桥接代码](../tool/file-hmr-client.mjs) 等同一批接收回调切换好所有类后才执行 `reload`。终端显示的是接收方，浏览器调试日志同时显示更新的模块及接收方。
- `inline`、常量、导入列表、声明结构、复杂推断结果、文件增删或多个文件同时变动，可能需要重建或刷新页面。新依赖需要其他 Kotlin 模块额外导出符号时也会重新链接。普通编译错误会保留上次成功的 JS。修改后端实现时可运行 `npm run test:files:verify`，用独立 K2JS 对照常驻编译器的输出。

## 浏览器实测

macOS arm64，Node 23.11.0，Kotlin 2.5.0，TypeScript 6.0.3，Vite 8.4.4，Vue 3.5.44。工具链已有缓存，开发构建首次启动耗时 12.368 秒。每组预热一次，再连续执行 12 次，每次收到回执后等 180 ms。以下耗时均为毫秒。主指标从写入文件开始，直到 Vite 客户端结束本批更新并在 Vue `nextTick` 后回执。该指标未计量屏幕绘制。

| 修改来源 | Vite 最终更新 | 写入至回执中位数 | P90 | 范围 | Vite 事件至回执中位数 |
| --- | --- | ---: | ---: | ---: | ---: |
| `HeaderTitle.kt` | `ShelfHeader` | 58.5 | 62 | 55–73 | 46.5 |
| `Labels.kt` | `BookCover` 和经 `HeaderTitle` 引用的 `ShelfHeader` | 61 | 72 | 52–79 | 48 |
| `WindowTitle.kt` | `main.ts` 修改浏览器标题 | 56 | 59 | 49–73 | 42 |
| `Progress.kt` | 经 `catalog.ts` 影响 `BookCard` 和 `Shelf` | 67 | 71 | 54–71 | 54.5 |
| `catalog.ts` | `BookCard` 和 `Shelf` | 166 | 187 | 115–189 | 67.5 |

[浏览器逐次记录](../benchmarks/kvue-imports-browser.csv) 保留了预热轮次、实际改写的 JS、Vite 的 `acceptedPath` 和接收模块。65 次回执的应用实例标识都相同，没有整页刷新。`catalog.ts` 组从写入到 Vite 文件事件的中位数为 99.5 ms。修改作者名时没有重写 Kotlin 产物，已有的 TS 声明和解析结果可复用，错误参数仍会触发类型诊断。

[同一轮的 Kotlin 编译记录](../benchmarks/kvue-imports-compiler.csv) 覆盖 52 次 Kotlin 修改。每轮只编译一个源文件，复用其余 20 份 FIR。测试逐轮检查了开发产物的 inode 和纳秒修改时间，只有对应的实现 `.mjs` 改动，导出入口、其他实现和声明文件均保持原样。私有缓存不计入产物，测试未开启源码映射。

| Kotlin 文件 | 工作线程中位数 | 前端中位数 | JS 后端中位数 |
| --- | ---: | ---: | ---: |
| `HeaderTitle.kt` | 39.5 | 17.5 | 5 |
| `Labels.kt` | 40 | 17.5 | 5 |
| `WindowTitle.kt` | 36.5 | 12 | 4 |
| `Progress.kt` | 39.5 | 18.5 | 4.5 |

**状态保留取决于谁接收更新。** 前三组共 39 轮，每次都保留了「在读」、搜索词「海风」、197 页草稿和输入焦点。后两组涉及根组件 `Shelf`，重挂载会重置它持有的状态。测试在这些轮次中逐一核对进度和作者，例如第一轮把进度倍率从 100 改成 80，海风来信的 144 / 256 页应从 56% 变成 45%。Vite 按模块跟踪依赖，即使根组件没有调用 `percentage`，它对 `catalog.ts` 的其他导入也会让它受到影响。

独立模板在仓库外通过 `npm ci`、`vite build`、`kjs check` 和 `tsc`。生产构建的 45 个中间 ESM 最终打包成一个 299,845 字节的 JS 文件，使用 Node gzip 压缩后为 77,042 字节。

## 复测命令

```sh
npm test
npm run test:files:verify
KJS_SHELF_RESULTS=./imports.csv npm run bench:imports:live -- 12 5297 --cross
```

[实测脚本](../scripts/bench-imports.mjs) 在临时目录准备书架。先在浏览器里选择「在读」，搜索「海风」，点击「记录进度」并输入 197，保留焦点。终端按回车执行前三组，再按回车测试根组件更新。省略 `--cross` 可以只测前三组。若端口已保存阅读进度，选择一个未使用的端口，以便按初始 144 页核对进度结果。
