# JS KLIB 双向消费

这项对照固定使用 Kotlin 2.5.0。Gradle 只负责构建 KMP 生产端。原版消费端直接调用官方 `K2JSCompiler`，没有加载 kjs 编译器插件。另一个消费端用 kjs 的 `localKlibs`。

| JS KLIB 生产方式 | 原版 Kotlin/JS 消费 | kjs 消费 |
| --- | --- | --- |
| Gradle KMP，公共源码编译到 JS | 直接通过 | 直接通过 |
| kjs，`compilerPlugins: []` | 直接通过 | 直接通过 |
| kjs，启用默认插件 | 需要匹配的 `dev.kjs.runtime` KLIB | 直接通过 |

[生产端](../integration/dual-stack/Library.kt) 和 [消费端](../integration/dual-stack/Use.kt) 分别验证构造器、属性、方法、泛型、集合、内联具体化类型判断、挂起调用与单例初始化。六项的 Node 执行结果均为 `A:Book/Album/Third/42/Book/1`。

默认 kjs 产物在原版消费端单独使用时可以通过前端和链接。Node 构造 `Book` 时出现 `IrLinkageError`，缺少 `dev.kjs/finishJsProperties`。在原版消费端两次编译的 `-libraries` 里都加上同版本的 `dev.kjs.runtime` 后可直接复用同一份上游归档。只安装 JS 标准库无法补齐这个 Kotlin 符号。

## 复验

完成 [KMR 本地准备](kmr.md#本地复验)，准备 JDK 21 和 Gradle。本次使用 Gradle 9.7.1。

```sh
npm run test:kmp
# 已缓存依赖时可以显式选择本机 Gradle 并离线验证
npm run test:kmp -- --gradle /path/to/gradle --offline
```

[验证脚本](../scripts/kmp-compatibility.mjs) 把三个生产端及运行时的 KLIB 复制到 `.kjs/dual-stack/`，销毁临时生产工程，每组消费都使用独立目录。消费前后校验 SHA-256，结果、缺失符号及重试需要的依赖保存在 `result.json`。仅对已经确认的上述缺失符号重试，其余错误会使测试失败。

此结论适用于示例覆盖的 API。当前的挂起函数立即完成。集合继承、真实异步恢复、`@KjsInline`、`@JsView`、插件生成的公共 API 和跨包类型身份还需要单独对照。不能由此推断任意两个库可以互换发布物。
