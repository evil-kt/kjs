# Kotlin 与 TypeScript 异步书架

[目录服务](src/catalog.ts)提供异步查询和事件订阅。[Kotlin 书架](src/Main.kt)用 `await()` 读取只读字段，先发起两次请求再等待结果。运行[调用方](run.mjs)可验证异步返回、拒绝、事件顺序及解除订阅。示例关闭了逐调用的 TS 回退，无需安装 `kotlinx.coroutines`。

在 kjs 仓库根目录运行 `npm run demo:coroutines`，或用 `npm run idea:coroutines` 打开项目。在解压后的独立示例目录运行以下命令。

```sh
npm ci
npm run check
npm run demo
```

```ts
import { findBook, saveAll, visitBook } from "./dist/books.mjs"

const book = await findBook(1)
console.log(book?.title)
console.log(await Promise.all(saveAll()))
const result = await visitBook(1, async (...args) => {
  console.log(args.length, args[0].title)  // 1 Kotlin
})
console.log(result)  // undefined
```

可在 IDEA 中把 `first.await().title` 改成 `first.await().email`，或在 `mapBooks { save(it) }` 里查看 `it.` 的成员。保存、重新编译后，公开声明位于 `dist/books.d.mts`。

`run.mjs` 还会控制 `visitBook` 的最后一次挂起。JS 回调完成后，Kotlin 直接用 `undefined` 完成导出的 Promise，调用方在两个嵌套的微任务之间恢复。

`onBook` 的回调声明为 `void`。该示例的 `notify` 主动用 `Promise.all` 等待所有处理器，因此可以在 `listen` 上局部抑制 `KJS_IGNORED_PROMISE`。换成会直接丢弃结果的事件宿主时，请自行处理拒绝。
