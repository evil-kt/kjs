# Kotlin 数据类与 TypeScript BookStore

在独立示例目录运行 `npm ci --ignore-scripts`、`npx kjs setup` 和 `npm run demo`，可用 `npx kjs idea` 在原版 IntelliJ IDEA 2026.3 中打开工程。最后输出 `[{"id":4,"title":"KJS"}]`。

如果在 kjs 源码仓库根目录，运行 `npm ci` 和 `npm run demo:store`。用 `npm run pack:idea:store` 在 `release/native-idea/` 生成插件 ZIP 和带实验版 CLI 的独立示例。若选择安装 ZIP，请先在应用目录执行 `npx kjs setup`，再打开 `kotlin.json`。

[store.ts](src/store.ts) 提供 `Book`、`Page<T>`、`BookSummary`、默认导出 `BookStore` 和泛型类 `Store<T>`。[Main.kt](src/Main.kt) 定义本地 `data class Book`，用 `as JsBook` 引用 TS 接口。两个声明可以同名。

```kotlin
val books = arrayListOf(Book(1, "Kotlin"), Book(2, "JavaScript"))
val store = BookStore(books)
val row = store.find(1.0)
row.title = "FIR"
check(books[0].title == "FIR")
```

- 列表本身就是 JS 数组，行对象保留 Kotlin 原型。TS 的 `readonly Book[]` 限制容器结构修改，`Book.title` 仍然可写。示例同时验证 TS 写回、列表身份和原地清空后的读取。
- `Store<JsBook>(row).get("title")` 推断为 `String`。将键改成 `"email"`，或给 `row.id` 赋值，Kotlin 会在对应位置报错。这里的 `typescript.fallback` 为 `error`，TS 6 参与声明预处理，各次调用在 JVM 上求值。
- [consumer.ts](src/consumer.ts) 从生成的声明检查 `edit` 的输入和返回值。[run.mjs](run.mjs) 验证实际 JS 引用与原型。
- 补全 `page.current.`、`store.`、`Store.` 和 `typed.` 时，接收者决定候选。仓库根目录的 `npm run test:idea:store` 会在临时工程额外验证未保存的导入和重导出导航。

在包含原版编译器实验的开发分支，使用 `npx kjs compile --stock --force && node run.mjs` 验证 Kotlin 2.5.0 的无补丁路径。在仓库根目录执行 `npm run test:store:stock` 可同时对照默认编译器、负例、Vite 增量更新和仅有 KLIB 的下游工程。范围与限制见 `docs/stock-compiler.md`。

详见 kjs 仓库的 `docs/named-types.md` 与 `docs/native-interop.md`。
