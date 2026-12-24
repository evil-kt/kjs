# Vite 与共享 Kotlin/JS 运行时对照

从 kjs 源码仓库使用时，在根目录运行 `npm run bench:stdlib -- --pack` 生成 `release/stdlib-vite.tar.gz`。下面的命令在解压后的 `stdlib-vite` 目录中执行，需要 Node.js 22.14+ 和 npm。

```sh
npm ci
npm run check
npm run demo
npm run bench
```

`npm run bench` 使用 Vite 构建同一个 `src/compare.ts` 三次，将三个自包含的 ES 模块写入 `dist/`，分别执行并报告压缩前后的字节数。示例已含预编译的三个本地 npm 包，无需 kjs、JDK 或 Gradle。

| 模式 | 使用的产物 | 预期输出 |
| --- | --- | --- |
| embedded | 两个各自内联标准库的业务模块 | Ada 7 false |
| reference | 两个独立 npm 包及裁剪转换前的共享运行时 | Ada 7 true |
| shared | 普通 npm 解析，使用已支持 Tree Shaking 的共享运行时 | Ada 7 true |

最后一列布尔值来自 Kotlin 的 `is Pair<*, *>`。两种共享模式使用相同的业务包。仅对照组通过别名加载 `controls/` 下的文件，正常使用时只需 `vendor/` 中的三个包。新增代码可以尝试直接修改 `src/compare.ts`，此时也需要同步调整 `bench.mjs` 的预期输出与体积断言。

运行 `npm run demo` 可以单独测试完整 TypeScript 调用、泛型推断与 JavaScript 构造器身份。
