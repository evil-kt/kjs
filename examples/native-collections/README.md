# Kotlin 和 TypeScript 共用 Map 与 Set

[Main.kt](src/Main.kt) 创建页数表和标签集。[catalog.ts](src/catalog.ts) 直接在这两个集合上调用 `set` 和 `add`。Kotlin 用同一引用读取更新，遍历 TS 提供的图书索引，并将索引返回给 JavaScript。运行程序会检查对象身份和内容。

在仓库根目录运行 `npm run demo:collections`，或用 `npm run idea:collections` 打开独立 IDEA 环境。使用已打包的独立示例时，在解压后的 `native-collections` 目录运行以下命令。

```sh
npm ci
npm run check
npm run demo
```

结果包含 `Kotlin (120)` 和 `JavaScript (90)`。`dist/collections.d.mts` 中的 `pageCounts()` 可以直接调用 `.set`，`readingList().get("kt")` 的类型为 `Book | undefined`。`defaults()` 与 `languages()` 对 TS 只提供只读操作。

用 `npx kjs idea` 打开项目，把 `current.title` 改为 `current.`，应看到 `id` 和 `title`。`archive["js"]!!.email`、`featured.add("other")` 和 `current.id = 3.0` 都会报错。撤销后检查恢复正常。

本例使用 Kotlin 2.5.0、ES2015 和 TS 6，`typescript.fallback` 设为 `error`。TS 仍负责预处理声明。所有调用的类型推断都在 Kotlin 前端完成。

