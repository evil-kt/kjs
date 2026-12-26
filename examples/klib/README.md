# 同一份 npm 包供 TypeScript 和 Kotlin 使用

[records](records/src/Records.kt) 导出通用构造器 `record` 和已确定返回结构的 `preset`。[lookup](lookup/src/Lookup.kt) 导出泛型 `field`、`badge`、`describe` 和另一个同名的 `preset`。两者没有互相引用。它们各自拥有一份形如 `{ rank: Int }` 的嵌套结构。

每个包包含 `package.json` 和 `dist/` 下的 `.klib`、`.mjs`、`.d.mts`。三个文件均由一次 `kjs compile` 生成。包中没有 Kotlin 源码和手写声明。

两个库在不同目录各自编译。`records.entry` 创建 Kotlin `Pair`，`lookup.isEntry` 执行 Kotlin 的 `is Pair<*, *>`，`lookup.entryRank` 读取数值。两个示例为了只发布一个业务 ESM，显式使用 `-Xir-per-module`，仍共用 [`@evil-kt/stdlib`](../../docs/shared-stdlib.md)。`npm run demo:klib` 与 IDEA 示例只通过 kjs 获取标准库。`npm run demo:ts` 和 `pack:klib` 另行验证完全没有 kjs 的纯 TypeScript 消费端，在临时目录安装相同版本的独立运行时。

| 消费端 | 使用的文件 | 期望输出 |
| --- | --- | --- |
| [TypeScript 6](typescript/src/main.ts) | `exports.types` 指向声明，`exports.import` 指向 ESM | `Ada/4 KJS/7 editor` 和 `Shared Kotlin Pair Ada 4` |
| [Kotlin](consumer/src/Consumer.kt) | `kjs.libraries` 指向 KLIB，仅启用 Kotlin 标准库，关闭回退 | `Ada/4 KJS/7` |

[TS 类型用例](typescript/src/inference.test.ts)覆盖精确键集合、字面量、嵌套类型、可选值、只读属性和共享泛型。`test:dts` 在移走全部 KLIB 后运行 TS。`test:klib` 在移走 JS 和所有 TS 声明后运行 Kotlin。

## 直接运行

在仓库根目录执行下面的命令。`demo:klib` 和测试都会从当前源码重新制包，无需预先安装示例依赖。

```sh
npm run demo:ts
npm run bench:stdlib
npm run test:stdlib
npm run demo:klib
npm run test:dts
npm run test:klib
npm run test:idea:klib
```

在已安装 IDEA 2026.3 的机器上，`npm run idea:klib` 会在独立目录打开配套的 Kotlin 消费端。修改过上游后，先用 `npm run pack:klib` 刷新两个本地包。

要复测 Vite 的最终体积，执行 `npm run bench:stdlib -- --pack`。解压 `release/stdlib-vite.tar.gz` 后，在 `stdlib-vite` 中运行 `npm ci` 和 `npm run bench`。两组对照使用相同的 [TypeScript 入口](vite/compare.ts)，详见[运行说明](vite/README.md)。

## 在仓库外使用

执行 `npm run pack:klib`，解压 `release/typescript-consumer.tar.gz` 后，在 `typescript-consumer` 中运行 `npm ci` 和 `npm run demo`。这个工程依赖两个本地业务包、共享标准库和 TypeScript 6。

Kotlin 版本使用同一次打包生成的 `release/klib-starter.tar.gz`。它按 KLIB 重新链接，无需安装共享 npm 运行时。首次使用需要能下载未缓存的 npm 依赖和 Kotlin 工具链。

```sh
tar -xzf release/klib-starter.tar.gz
cd klib-consumer
npm ci
npm run demo
```

在消费端目录运行 `npx kjs idea`，由工具包准备 IDEA 2026.3 所需的 K2 副本和插件，再按[消费端说明](consumer/README.md)验证补全与读写。

实现说明见 [TS 导出](../../docs/typescript-exports.md)和 [KLIB 投影索引](../../docs/klib-projections.md)。
