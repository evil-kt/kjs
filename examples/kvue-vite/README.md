# 拾页 · KVUE + Vite

用 Node.js 22.14+ 和 npm 在 macOS 或 Linux 上运行。独立模板的 `vendor/` 内含 kjs 和 KVUE 两个本地 npm 包。首次编译需要联网下载 Kotlin 工具链、私有 JRE 21 和 KSP 引擎，无需预装 Java、Kotlin、Gradle、Maven 或 Webpack。

```sh
npm ci
npm run dev
```

浏览器打开终端给出的地址。试试搜索书名、切换“想读”、更新进度或输入超过总页数的数字。进度保存在当前浏览器和站点的 localStorage 中。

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
