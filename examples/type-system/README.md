# 在 Kotlin 里调用 TypeScript 和 Vue

这个小工程用 Node、kjs 和 Vue 验证调用点推断。可以先读 [src/Views.kt](src/Views.kt) 里的 `observeCounts`。TS 源码在 [src/api.ts](src/api.ts)，其余 Kotlin 调用在 [src/Types.kt](src/Types.kt)。没有 KVUE、Gradle 或 Webpack 依赖。

## 运行

独立压缩包包含配套的 kjs npm 包和锁文件。解压后在本目录用 Node.js 22.14 或更新版本运行以下命令。首次安装需要下载依赖和托管的 JVM、Kotlin/JS 工具链。

```sh
npm ci
npm run demo
```

若已在 kjs 开发仓库根目录安装依赖，直接从根目录执行 `npm run demo:types`。运行脚本会编译 Kotlin 和 TS，再用 [run.mjs](run.mjs) 断言字段值、引用相等性、实际通知与停止监听。产物在 `dist/`。

## 同一个 ref 的三种读法

`observeCounts` 把同一个 `ref(2)` 同时放在字段和数组里。下面三行都能通过 Kotlin 检查。

```kotlin
val property: Int = deep.count
val element: Int = deep.items[0].value
val original: Int = shallow.count.value
```

普通响应式对象的字段自动解包。数组元素和浅层响应式对象保留包装。改成 `deep.count.value` 会报成员不存在，给 `doubled.value` 赋值会报只读。把 `deep.count` 从 2 改为 5 后，`watch` 把新旧计算值 10 和 4 传给 JS。运行脚本会验证这两个值。

## 在 IDEA 里试

[Signals.kt](src/Signals.kt) 使用 `effect` 返回的对象。输入 `runner.` 会看到 `effect` 和 `invoke`。直接调用 `runner()` 返回 Int。把普通函数传给 `stop` 会因缺少 runner 的附加成员而报错。方法里的 `labels()` 来自本地 TS 声明，`messages["title"]` 是 String，写入数字会被拒绝。运行脚本会检查真实订阅在 `stop` 后不再触发。

安装 npm 依赖后使用 `npx kjs idea` 打开工程。需要 IDEA 2026.3。工具包在独立目录中配置匹配的 K2 扩展和插件。请只信任认可的项目。可以在编辑器里逐个试以下改动，试完撤销。

| 在 `src/Types.kt` 中操作 | 观察结果 |
| --- | --- |
| 在 `records` 中输入 `summary.` | 只有 `name` 和 `address`。访问 `summary.meta` 会报错 |
| 将 `book.name` 改成 `book.email` | `select` 回调只选了 `id` 和 `name`。再把 `"email"` 加到数组，错误消失 |
| 输入 `describe(record("address" to record("" to "")))`，在内层第一个字符串里补全 | 提示 `town`、`zip`，其中 `zip` 可省略。补全后仍需补上外层 `name` |
| 尝试 `copy.meta.rank = "4"` 或 `frozen.name = "A"` | 第一处期待 `Int`，第二处只读 |
| 在 `mixedRows` 里输入 `rows[0].` | 异形行只有公共字段 `name`。`matchEntry` 返回的结果在判空后才能安全读取分支字段 |
| 在 `reactive` 中对 `alias.value` 和 `title.value` 分别赋值 | `ref` 可写，`computed` 返回的只读值拒绝赋值 |
| 在 `reactiveRows` 查看 `edit` 和 `replace` | 修改代理字段、替换整行都能触发真实的 Vue 监听器，原始行保持原引用 |

## 三种回退策略

[kotlin.json](kotlin.json) 里的 `typescript.fallback` 默认为 `"typescript"`。改成 `"error"` 后，当前示例仍能编译。此时尝试读取 `doubled.effect`，会在该字段报告需要 TS。恢复默认配置后可以按需展开。`"dynamic"` 会放宽无法确定的类型，可能失去对应成员的诊断。已经能确定的错误在三种模式下都保留。修改后运行 `npm run build`，或等待 IDEA 同步环境。

`record` 只是一个带 `@JsSignature` 的普通 Kotlin 函数。签名负责声明类型关系，创建对象的是函数体。这里的 `jsinfer` 是 kjs 提供的编译期标记接口。JS 入口显式写成 `dynamic` 的导出值仍然对外显示为 `any`。
