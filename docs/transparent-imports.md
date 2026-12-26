# Kotlin 直接导入 JS、TS 与 npm

Kotlin 可以从本地模块、npm 包和 Node 内置模块导入函数、对象、类型和类。模块发现以当前环境的 Kotlin 源码为准。无需在 `kotlin.json` 中重复列出 `typescript.api` 或 `typescript.npm`。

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
| `import local.catalog.*` | 该模块支持的类型和值。声明合并后仍按导出身份查找 |
| `import local.store.default as BookStore` | 默认导出。类在类型位置表示实例，在值位置表示构造器 |
| `import local.store.BookSummary` | TS 类型别名，只在编译和分析时使用 |
| `import npm.vue.Ref` | 允许在 Kotlin 参数、返回类型或容器中使用 `Ref<T>` |

作用域和含连字符的路径段使用 Kotlin 反引号。下面的模块名为 `@sample/text-lib/strings`。

```kotlin
import npm.`@sample`.`text-lib`.strings.label as describe
```

- `local` 在当前环境的源码根中按路径段查找，支持 `.ts`、`.mts`、`.js`、`.mjs`。多个根或文件同时命中会报歧义。同一子路径在不同环境中可指向不同文件。
- `npm` 只解析项目清单中声明的直接依赖。`dependencies` 列表存在时还会按它筛选。包的子路径由 TypeScript 按项目配置解析，运行时保留原始包名和子路径。kjs 不自动安装缺少的包。
- TS 优先读包的类型声明。没有声明的直接 JS 依赖可通过 JS 和 JSDoc 推断，启用 `allowJs` 时默认使用 `maxNodeModuleJsDepth: 1`，尊重 `tsconfig.json` 里的显式设置。本地 JS 也遵循工程的严格检查选项，缺少形参类型时可补 JSDoc。
- 使用显式具名导入只生成当前环境请求的符号。Kotlin 的 `as` 和相同模块的多次导入共用声明。`*` 会扩大生成范围。仅类型导出不生成运行时绑定。
- 仍可使用 `typescript.api`、`typescript.npm`、`bindings.modules` 与原有 `dev.kjs.tables`、`dev.kjs.npm` 包名。命名类型和类通过[透明导入](named-types.md)启用。

### 文件路径和别名

```kotlin
import `@/model`.default as load
import `@/model`.Item
import `components/BookCard.vue`.default as BookCard
```

`@/model` 可以由 `tsconfig.json` 中的 `"paths": { "@/*": ["./src/*"] }` 解析。Vite 构建和热更新也会查询匹配的 `resolve.alias`，并用真实文件路径核对映射。若两者都配置且指向不同文件，构建会在 Kotlin import 报出冲突。建议让两者保持一致，方便命令行和 IDEA 独立解析。仅定义在 Vite 配置中的别名只在 Vite 构建时可用。

目标须位于当前环境的源码根内。没有加载器的文件路径仅支持本地 JS 和 TS，此处的 Vue 组件由[绑定插件](binding-plugins.md)负责。路径不相对于正在编辑的 Kotlin 文件解析，不接受 `../` 路径。

## 检查、链接与更新

[导入发现](../tool/imports.mjs)只读取所属环境中 Kotlin 文件的导入头。跳过注释和字符串，保留导入位置。随后 [TS 6](../tool/api.mjs) 解析真实模块，通过 [TsSymbol](../tool/symbols.mjs) 记录来源，按需生成类型别名与外部值引用。每个模块拥有独立声明空间，FIR 通过声明的包和原始符号查找投影规则。不同模块的同名导出可以使用不同的参数和返回类型。

本地 TS 入口直接引用 `virtual:kotlin` 或 `.kt` 时，第一轮先提取独立声明，需要能单独生成声明的导出签名。Kotlin 链接后再用真实的 `.d.mts` 或逐文件声明检查 TS 实现并核对签名。Vite 将每个本地入口解析回真实文件，普通 TS 导入与 Kotlin 导入共享模块。独立 JS 输出用同一张 Rolldown 模块图生成多个入口，共享的依赖只初始化一次。

增删导入会重新计算实际绑定集合。集合或声明变化时重新建立编译上下文，检查失败时保留最后成功的输出。普通 Kotlin 函数体修改可继续复用常驻 FIR/IR。IDEA 在导入位置按需查询候选。编辑器新增的导入通过工程私有通道传给分析进程，重建绑定需要等待短暂同步，未保存的修改不会进入 Vite 工程。IDEA 为当前环境允许的直接 npm 依赖建立值导出索引，包括作用域包和可枚举的公开子路径。输入 `ref` 后可按包名选择 Vue 候选，插入 `import npm.vue.ref`。已有别名会复用，文件内同名声明会触发别名导入，只替换当前编辑位置。索引只读取 TS 类型与导出，不会执行包入口。

## 宿主和类型身份

根据平台选择 npm 的 `node`、`bun` 和 `browser` 条件，并区分 Kotlin 生成的 import 和 require。运行时和声明路径分别解析，保留包内声明的条件顺序。多个宿主选中不同 JS 入口时，错误会列出冲突项。将这些平台拆入独立环境可以分别检查。

## IDEA 参数提示与快速文档

对于已导入的 TS 函数，参数提示保留各个重载的形参名、可选标记和回调参数。输入 `select(arrayOf("…"))` 时，可以补全 `keyof Book` 约束的字面量键。Lambda 内成员仍由实际选择的键决定。快速文档并列显示 Kotlin 可调用签名、原始 TS 签名和可用的 JSDoc。

编辑不完整时，提示只依据已有实参的数量、常量及直接可判定的类型排除不匹配项。复杂泛型重载仍可能保留多个候选，最后的调用检查由 FIR 和项目配置的求值器完成。

普通导入能保留枚举成员身份、可调用对象的属性和字符串索引。`const enum` 在运行时可能没有对象，值导入会收到诊断。通过 `bindings.globals` 或平台选择全局对象后，用 `import dev.kjs.globals.catalog` 请求其投影视图。

[本地循环引用](interop-round.md#kotlin-与本地-ts-互相引用)展示 TS 导入 `Book`、Kotlin 调用 TS 再拿回原实例的完整写法。首轮按限定名识别 Kotlin 类，第二轮用真实声明检查实现。

## 回归验证

| 命令 | 检查 |
| --- | --- |
| `npm run test:store` | 默认导出、类、泛型、别名、重导出、命名空间合并和 Vite 路径冲突 |
| `npm run test:idea:store` | 类型与值提示、泛型错误、未保存导入和定位到原始声明 |
| `npm run test:imports` | Kotlin 导入解析、过滤、别名、作用域与子路径、同名函数、Node 执行、错误恢复和增量失效 |
| `npm run test:idea:shelf` | 真实 IDEA 中的导入候选、按需成员、错误参数、未保存导入与撤销、TS 反向声明 |
| `npm run test:vite` | 从本地 npm 包安装书架，独立构建与检查 |
| `npm run test:files` | 分文件链接、已有配置兼容与书架常驻编译 |
