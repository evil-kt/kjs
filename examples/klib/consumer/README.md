# 仅从两个 KLIB 使用 jsinfer

运行 `npm ci` 和 `npm run demo`，预期输出 `Ada/4 KJS/7`。源码仓库里的版本首次安装用 `npm install`。第一次使用时 kjs 需要准备 Kotlin/JS 工具链。

已安装 IDEA 2026.3 时运行 `npx kjs idea`。启动器在缓存中创建带三个 K2 扩展点的副本和匹配的插件。只准备文件可以用 `npx kjs idea --prepare`。信任工程后，在 `src/Consumer.kt` 尝试下列表达式。

| 表达式 | 预期 |
| --- | --- |
| `user.` | `meta` 和 `name` |
| `wrapped.profile.meta.` 或 `selected.` | `rank: Int` |
| `badge.` | `code`、`meta` 和 `note: String?` |
| `example.lookup.badge("gold").meta.` | `rank: String` |
| `describe(record("…" to ""))` | 字符串内提示 `meta` 和 `name` |
| `field(user, "email")` | 键不属于 `"name" \| "meta"` |
| `wrapped.profile.meta.rank = "4"` | 应赋值为 `Int` |
| `badge.code = "other"` | 只读属性 |

两个业务包还带有独立的 ESM 与 TS 声明。这个 Kotlin 工程只需 KLIB 和 `package.json`。消费端关掉了 TS 查询回退及公开声明输出。公开结构通过 `jsinfer` 和 KLIB 索引恢复。显式关闭 kjs 编译器插件会关闭结构成员解析。共享标记库由 kjs 在本地按 Kotlin 版本和标记源文件摘要缓存。
