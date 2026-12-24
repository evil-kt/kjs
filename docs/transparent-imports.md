# Kotlin 直接导入 JS、TS 与 npm

从 kjs 0.26.0-transparent.1 起，Kotlin 可以从本地模块、npm 包和 Node 内置模块导入具名值。模块发现以当前环境的 Kotlin 源码为准。无需在 `kotlin.json` 中重复列出 `typescript.api` 或 `typescript.npm`。

## 运行书架

在仓库根目录执行 `npm ci` 和 `npm run dev`。在另一终端执行 `npm run idea:shelf` 打开独立的 IDEA 2026.3。也可以用 `npm run pack:shelf:tree` 打包带分文件热更新的版本，在解压出的项目里运行 `npm ci`、`npm run dev` 和 `npx kjs idea`。

[书架配置](../examples/kvue-vite/kotlin.json)只保留环境、源文件范围和 Schema。Vue 仍是 [package.json](../examples/kvue-vite/package.json) 中的直接依赖。

```kotlin
import local.catalog.select
import local.readingStatus.statusLabel
import npm.vue.capitalize as titleCase

val titles: Array<String> = select(arrayOf("key", "title")) { book ->
    titleCase(book.title)
}
val status: String = statusLabel(144.0, 256.0)
```

- [catalog.ts](../examples/kvue-vite/src/catalog.ts) 使用 `Pick<Book, K>`。在 [Shelf.kt](../examples/kvue-vite/src/Shelf.kt) 中选择 `key` 和 `title` 时，`book.` 只补全这两个字段。读取 `author` 会报错，选择该字段后即可读取。
- [readingStatus.js](../examples/kvue-vite/src/readingStatus.js) 用 JSDoc 标注两个数值参数。传入字符串时，检查会在 Kotlin 实参上报错。
- [BookCover.kt](../examples/kvue-vite/src/BookCover.kt) 引用 Vue 的 `capitalize`。在 IDEA 中输入 `import npm.vue.` 也能看到尚未绑定的 `ref`、`computed` 和 `watch`。导入 `ref as stateOf` 后，`stateOf(42).value` 的 Kotlin 类型为 `Int`。

## 路径规则

| Kotlin 导入 | 模块 |
| --- | --- |
| `import local.catalog.findBook` | 当前 Kotlin 源码根下的 `catalog.ts` |
| `import local.books.labels.format` | `books/labels` 文件或 `books/labels/index` 入口 |
| `import npm.vue.ref as stateOf` | 包 `vue` 的 `ref`，只改变 Kotlin 调用处的名字 |
| `import node.path.basename` | `node:path` 的 `basename`，需要合适的宿主类型，例如 `platform: "node"` |
| `import local.catalog.*` | 该模块支持的全部具名值 |

作用域和含连字符的路径段使用 Kotlin 反引号。下面的模块名为 `@sample/text-lib/strings`。

```kotlin
import npm.`@sample`.`text-lib`.strings.label as describe
```

- `local` 在当前环境的源码根中按路径段查找，支持 `.ts`、`.mts`、`.js`、`.mjs`。多个根或文件同时命中会报歧义。同一子路径在不同环境中可指向不同文件。
- `npm` 只解析项目清单中声明的直接依赖。`dependencies` 列表存在时还会按它筛选。包的子路径由 TypeScript 按项目配置解析，运行时保留原始包名和子路径。kjs 不自动安装缺少的包。
- TS 优先读包的类型声明。没有声明的直接 JS 依赖可通过 JS 和 JSDoc 推断，启用 `allowJs` 时默认使用 `maxNodeModuleJsDepth: 1`，尊重 `tsconfig.json` 里的显式设置。本地 JS 也遵循工程的严格检查选项，缺少形参类型时可补 JSDoc。
- 使用显式具名导入只生成当前环境请求的符号。Kotlin 的 `as` 和相同模块的多次导入共用声明。`*` 会扩大生成范围。仅类型导出不生成运行时绑定。
- 仍可使用 `typescript.api`、`typescript.npm`、`bindings.modules` 与原有 `dev.kjs.tables`、`dev.kjs.npm` 包名。默认导出、纯类型的 Kotlin 导入、通用构造器语法和任意 Vite 别名尚未覆盖。需要时可先在本地 TS 文件中提供具名导出。

## 检查、链接与更新

[导入发现](../tool/imports.mjs)只读取所属环境中 Kotlin 文件的导入头。跳过注释和字符串，保留导入位置。随后 [TS 6](../tool/api.mjs) 解析真实模块，按导出名生成 `external`。每个模块拥有独立声明空间，FIR 通过声明的包和原始符号查找投影规则。不同模块的同名导出可以使用不同的参数和返回类型。

本地 TS 入口直接引用 `virtual:kotlin` 或 `.kt` 时，第一轮先提取独立声明，需要能单独生成声明的导出签名。Kotlin 链接后再用真实的 `.d.mts` 或逐文件声明检查 TS 实现并核对签名。Vite 将每个本地入口解析回真实文件，普通 TS 导入与 Kotlin 导入共享模块。独立 JS 输出用同一张 Rolldown 模块图生成多个入口，共享的依赖只初始化一次。

增删导入会重新计算实际绑定集合。集合或声明变化时重新建立编译上下文，检查失败时保留最后成功的输出。普通 Kotlin 函数体修改可继续复用常驻 FIR/IR。IDEA 在导入位置按需查询候选。编辑器新增的导入通过工程私有通道传给分析进程，重建绑定需要等待短暂同步，未保存的修改不会进入 Vite 工程。当前没有在任意表达式位置搜索整个 npm 依赖树并自动插入 import 的功能。

## 回归验证

| 命令 | 检查 |
| --- | --- |
| `npm run test:imports` | Kotlin 导入解析、过滤、别名、作用域与子路径、同名函数、Node 执行、错误恢复和增量失效 |
| `npm run test:idea:shelf` | 真实 IDEA 中的导入候选、按需成员、错误参数、未保存导入与撤销、TS 反向声明 |
| `npm run test:vite` | 从本地 npm 包安装书架，独立构建与检查 |
| `npm run test:files` | 分文件链接、已有配置兼容与书架常驻编译 |
