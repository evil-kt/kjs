# 拾页 · KVUE + Vite

用 Node.js 22.14+ 和 npm 在 macOS 或 Linux 上运行。独立模板的 `vendor/` 内含 kjs 和 KVUE 本地 npm 包。共享版还包含 `@evil-kt/stdlib`。首次编译需要联网下载 Kotlin 工具链、私有 JRE 21 和 KSP 引擎，无需预装 Java、Kotlin、Gradle、Maven 或 Webpack。

```sh
npm ci
npm run dev
```

浏览器打开终端给出的地址。试试搜索书名、切换“想读”、更新进度或输入超过总页数的数字。进度保存在当前浏览器和站点的 localStorage 中。

## 从 Kotlin 直接导入

`src/Shelf.kt` 使用 `import local.catalog.select` 读取 TypeScript 模块，使用 `import local.readingStatus.statusLabel` 调用带 JSDoc 的 JavaScript 函数。`src/BookCover.kt` 用 `import npm.vue.capitalize` 调用 Vue。只需在 `package.json` 中声明 Vue，`kotlin.json` 里无需再写这三个入口或函数列表。

在 IDEA 中输入 `import npm.vue.` 可以看到 `ref` 和 `computed` 等候选。把 `capitalize(it)` 临时换成 `capitalize(42.0)`，或给 `statusLabel` 的第一个参数传入字符串，可观察 Kotlin 实参上的类型错误。还原后运行 `npm run check` 验证。

## 试用源码增删、移动与类成员修改

仓库根目录的 `npm run pack:shelf:tree` 会生成 `release/kvue-vite-tree-starter.tar.gz`。解压后的 `kvue-vite-tree` 目录包含 `src/Presentation.kt` 和 `src/HeaderTitle.kt`。先运行 `npm ci`、`npm run dev`，然后在「海风来信」中输入一条未保存的阅读进度。

1. 新增 `src/Accent.kt`，内容见下方。Kotlin 会从 `decorate(Any)` 改选更具体的 `decorate(String)`，页头出现星号。
2. 将该文件移动并重命名为 `src/format/Moved.kt`。保留包名 `shelf`，观察终端中的重编文件和浏览器里的页头。
3. 删除新增的 `Moved.kt`。页头回到原来使用的重载。
4. 在 `src/Presentation.kt` 中把 `title` 改成 `fun title(value: String, tag: String = "!"): String = value + tag`。页头和封面分别调用同一类的两个方法，终端应只显示 `Presentation.kt` 和 `HeaderTitle.kt` 参与 Kotlin 编译，浏览器只重载页头。

```kt
package shelf

internal fun decorate(value: String): String = "★ " + value
```

这个模板由 Vite 直接启动。以下各节也介绍原书架和其他模板，具体文件以当前目录为准。

## 验证成员级 HMR

在包含 `src/Presentation.kt` 的模板中，打开浏览器控制台，保留进度草稿。先只把 `LabelsForShelf.title` 的方法体改成 `value + " ★"`，再单独修改 `cover`，最后让 `cover` 调用 `title(value)` 并再次修改 `title`。

前两次分别只会看到 `[kjs] reload shelf.ShelfHeader` 和 `[kjs] reload shelf.BookCover`。存在转调时，修改 `title` 会让两个组件一起更新。默认启用成员筛选。需要与原有的整模块传播对照时，可以在 `vite.config.ts` 使用 `kotlinJs({ memberHmr: false })`。

## Vite 直接导入 Kotlin 源文件

在 kjs 仓库根目录运行 `npm run pack:shelf:imports`，解压 `release/kvue-vite-imports-starter.tar.gz`，进入 `kvue-vite-imports` 运行上面的命令。这个模板使用 `vite`、`vite build` 和 `vite preview`。`vite.config.ts` 只注册一次 `kotlinJs()`，`npm run check` 仍由 kjs 执行。

`src/main.ts` 从 `./App.kt` 导入 `bookshelf`，从 `./WindowTitle.kt` 导入 `pageTitle`。`src/catalog.ts` 从 `./Progress.kt` 导入 `percentage`。这些声明使用 `@JsExport`，`tsconfig.json` 的 `rootDirs` 指向生成的逐文件类型声明。

在「海风来信」中输入一个未保存的页码，依次试试以下改动。

- 修改 `src/HeaderTitle.kt` 中的「私人阅读空间」，只有页头更新。
- 将 `src/Labels.kt` 中的 `text.trim()` 改为 `text.trim() + "!"`，页头和封面副标题一起更新。
- 修改 `src/WindowTitle.kt` 的返回值，`main.ts` 通过 `import.meta.hot.accept("./WindowTitle.kt", …)` 更新标签页标题。

改动根组件所依赖的代码时，其局部状态可能重置。修改公开签名、文件结构、`inline` 或常量时可能整页刷新。以下各节介绍仓库默认示例和此前的分文件模板。

## 试用跨文件增量编译

在直接导入版的 `src/Labels.kt` 中新增 `internal fun badge(text: String): String = "★ " + text`。保存后只需要编译 `Labels.kt`。在 `src/HeaderTitle.kt` 中导入 `import shelf.badge as decorate`，把函数体改为 `decorate(formatLabel("私人阅读空间"))`。此时只编译 `HeaderTitle.kt`，链接器会从缓存为 `Labels.mjs` 补充跨文件导出。

保留 `badge`，将原来的 `formatLabel` 改成下面的定义。

```kt
internal fun formatLabel(text: String, suffix: String = "!"): String =
    text.trim() + suffix
```

终端会列出 `Labels.kt`、`HeaderTitle.kt` 和 `BookCover.kt`。页头与封面应同时变化。删掉 `suffix` 的默认值，可检查调用方报错和撤销后的恢复。仓库根目录的 `npm run bench:abi:live -- 12 5312` 会在独立副本中复测这几种修改。

## 试用编译错误浮层

使用 `npx kjs idea` 打开当前目录，另开一个终端运行 `npm run dev`。直接导入版的 `src/HeaderTitle.kt` 中有 `formatLabel("私人阅读空间")`。把它改成 `formatLabel(noSuchTitle())` 并保存。点击 Vite 错误浮层的文件位置，已同步的 IDEA 会选中这个 Kotlin 文件，并把光标移到 `noSuchTitle`。修正代码或直接撤销并保存即可关闭浮层。

启动前就有编译错误时，开发服务仍会启动，首次修复后页面自动加载。已打开的应用遇到函数体错误时会继续使用上一次成功编译的产物。若你使用的模板没有 `HeaderTitle.kt`，可以在 `ShelfHeader.kt` 内将字符串替换为未定义的函数调用。

## 标准库模式

仓库示例默认由 Kotlin 在生产构建中内联标准库。要体验共享版，在 kjs 仓库根目录运行 `npm run pack:shelf:shared`，解压 `release/kvue-vite-shared-starter.tar.gz`，进入 `kvue-vite-shared` 后运行上面的命令。两版使用相同的 Kotlin 和 TypeScript 源码。

共享版在 `kotlin.json` 设置 `output.stdlib` 为 `@evil-kt/stdlib`，在 `package.json` 直接依赖对应的 npm 包。开发时应用和 KVUE 经同一份 ESM 转发到该包。生产包由 Vite 做 Tree Shaking。要在共享版上复测内联模式，可以删除 `output.stdlib` 后重启开发服务或重新构建。

## 按 Kotlin 文件生成 ESM

`npm run pack:shelf:files` 在 kjs 仓库生成 `release/kvue-vite-files-starter.tar.gz`。解压后的 `kvue-vite-files` 已经启用共享标准库，并设置 `compilerOptions.freeCompilerArgs` 为 `["-Xir-per-file"]`。在该目录运行 `npm ci` 和 `npm run dev` 即可测试。

在分文件版中，修改 `ShelfHeader.kt` 的渲染逻辑后，编译器只替换 `ShelfHeader.mjs`。Vite 终端显示接收更新的 `ShelfHeaderKVueGenerated.mjs`，浏览器调试日志会同时显示这两个路径。`shelf.mjs` 是稳定的导出入口。模块之间的依赖由 Vite 沿实际 ESM 导入跟踪，组件的替换使用 Vue HMR。修改接口或新增需要其他模块提供的导出可能导致重新编译与整页刷新。

- `src/Shelf.kt` 负责搜索和筛选状态，组合 `ShelfHeader`、`ShelfFilters` 和多张 `BookCard`。每张卡包含 `BookCover`，编辑时还会挂载 `ProgressEditor`。`src/App.kt` 导出应用入口和进度计算函数。
- `src/catalog.ts` 提供图书数据及存储 API，并调用 Kotlin 的 `percentage`。修改作者名称不改变 TS 声明，可以命中编译缓存。
- `src/main.ts` 导入 `virtual:kotlin`，`src/style.css` 和 `src/art` 由 Vite 处理。
- `package.json` 的 `dependencies` 安装 `@icecreamqaq/kvue`，`kotlin.json` 选择浏览器平台和 TS 绑定，kjs 自动加载满足平台要求的 KSP 与编译器插件。运行 `npx kjs deps` 可查看从 `node_modules` 解析出的 3 个 KLIB、插件入口和辅助 JAR。KSP 生成源码、Kotlin 声明和 ESM 在开发时写入 `.kjs/dev`，检查和生产构建写入 `.kjs/current`。

## 用 IntelliJ IDEA 编辑

安装 npm 依赖后运行 `npx kjs idea`。工具包用 IDEA 2026.3 的独立副本打开工程并加载配套 Kotlin 插件。请只信任你认可的工程，确认后等待首次导入和 KSP 完成。无需先启动 Vite。

在 `BookCard.kt` 中输入 `book.` 可补全图书的六个属性。在 `Shelf.kt` 的 `select` 回调中，`book.` 只会提示已选择的字段。把 `arrayOf("key")` 改成 `arrayOf("key", "title")` 后可直接使用 `book.title`。`reading(bookKey).` 应提示 `current`、`progress`、`save`。

生成文件位于 `.kjs-idea`。Kotlin 导出给 TS 的声明会在后台生成，模板的 `tsconfig.json` 已配置其查找路径。更换依赖后重新运行 npm 安装并点击 **Tools → Sync kjs Project**。如果 IDEA 的环境里找不到 Node，请设置 `KJS_NODE` 指向 Node 可执行文件。

## 试用组件热更新

1. 选择“在读”，搜索“海风”，点击“记录进度”，输入 `167`，先不保存。草稿只存在于 `ProgressEditor` 的本地 `ref`。
2. 修改 `src/ShelfHeader.kt` 中的“私人阅读空间”，保存文件。终端应显示 `text`，浏览器控制台应显示 `[kjs] reload shelf.ShelfHeader`。
3. 修改 `src/BookCover.kt` 类内的副标题显示逻辑，应只新增 `[kjs] reload shelf.BookCover`。两次更新后，搜索和筛选条件都还在，草稿仍是 `167`。此时点击保存应显示 `167 / 256 页 · 65%`。

开发服务首次启动会建立 Kotlin 增量缓存。普通 KVUI 文案可直接更新，改为 `span("reading".uppercase(), className = "caption")` 则会触发真正的 Kotlin 增量编译。终端应报告 `incremental`、`ShelfHeader.kt`、KLIB 和链接耗时。`Vite → Vue DOM → ack` 记录从检测到变更到 Vue 更新 DOM 后回执的耗时。

`FIR resident` 表示本轮复用了项目和依赖的前端符号，`IR resident` 表示复用了 JS 后端的标准库和依赖 IR。可以继续把封面副标题改为 `span(subtitle.uppercase())` 或 `span(subtitle.lowercase())`。遇到多文件变更，`FIR archive` 和 `IR rebase` 表示重新写入 KLIB 并重建后端上下文。用 `KJS_RESIDENT_FIR=0 npm run dev` 可以对比常规增量前端。

浏览器按组件类型热替换，修改同一种组件会影响它的所有实例。被替换组件及其子树可能重建。修改共享 Kotlin 代码、组件接口、组件集合或共享 TS 入口时会刷新页面。

## 检查和构建

```sh
npm run setup
npm run check
npm run build
npm run preview
```

`setup` 可选。首次下载完成后，可用 `npm run build -- --offline` 验证离线构建。生产部署只需要 `dist/` 中的静态文件。
