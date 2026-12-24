# kjs

使用 npm 和 Vite 构建 Kotlin/JS 项目。kjs 让 Kotlin 和 TypeScript 在同一个工程里互相调用，也能把 Kotlin 库打包给这两种语言使用。

项目目前处于实验阶段，支持 TypeScript 6 和 Kotlin 2.5.0、2.4.21。

## 运行示例

需要 Node.js 22.14+ 和 npm，支持 macOS 与 Linux。首次构建会下载并校验 JRE 21、Kotlin 编译器和所需依赖。无需预装 Java、Gradle 或 Webpack。

```sh
git clone https://github.com/evil-kt/kjs.git
cd kjs
npm ci
npm run dev
```

打开终端显示的地址即可体验 [KVUE 书架](examples/kvue-vite)。试着在书卡里输入阅读进度，再修改 [ShelfHeader.kt](examples/kvue-vite/src/ShelfHeader.kt) 的标题。Vite 会更新页头，保留书卡的编辑状态。

开发时，Kotlin 编译失败会在 [Vite 原生错误浮层](docs/vite-diagnostics.md) 中显示源码和出错位置。使用 `npx kjs idea` 打开同一工程后，点击位置即可跳到 IDEA 中对应的字符。

## Kotlin 调用 JS、TS 和 npm

书架直接从 [catalog.ts](examples/kvue-vite/src/catalog.ts)、[readingStatus.js](examples/kvue-vite/src/readingStatus.js) 和 Vue 导入函数。[kotlin.json](examples/kvue-vite/kotlin.json) 无需列出模块或导出。Kotlin 传入的字段列表决定回调中能访问哪些属性。

```kotlin
import local.catalog.select
import local.readingStatus.statusLabel
import npm.vue.capitalize

val titles = select(arrayOf("key", "title")) { book ->
    capitalize(book.title)  // String
    // book.author 会报错，因为没有选择 author
}
val status: String = statusLabel(144.0, 256.0)
```

反过来，TypeScript 可以通过 `virtual:kotlin` 导入 Kotlin 导出的函数。开启 `-Xir-per-file` 后也可以[按源码路径导入](docs/kt-imports.md)。独立发布的 npm 库则使用 `.mjs` 和 `.d.mts`，参见[同一份 npm 包的两个消费端](examples/klib)。

```ts
import { bookshelf } from "./App.kt"
```

## 常用命令

在仓库根目录运行。

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 构建书架到 `examples/kvue-vite/dist/` |
| `npm run demo:ts` | 用 TypeScript 调用两个 Kotlin 库 |
| `npm run bench:stdlib` | 对照内联、原始共享、支持 Tree Shaking 的共享运行时 |
| `npm run bench:shelf` | 比较书架生产包大小和常驻增量编译耗时 |
| `npm run pack:shelf:shared` | 生成启用共享标准库和组件 HMR 的独立书架 |
| `npm run bench:files` | 交替测量共享运行时按模块和按文件生成 JS 的成本 |
| `npm run pack:shelf:files` | 生成由 Vite 直接更新单个组件模块的书架 |
| `npm run pack:shelf:imports` | 生成直接由 Vite 启动、从 TypeScript 导入 `.kt` 的书架 |
| `npm run bench:imports:live` | 实测普通 Kotlin 函数的热更新，核对 Vite 选中的组件与页面状态 |
| `npm run bench:abi:live` | 实测新增函数、修改签名与导入时的 Kotlin 编译、JS 链接和浏览器热更新 |
| `npm run pack:shelf:tree` | 打包可试用文件增删、移动和类成员改动的独立 KVUE 书架 |
| `npm run bench:tree:live` | 在真实浏览器核对文件集合与成员 ABI 变化的编译范围和状态保留 |
| `npm run bench:members:live` | 单独修改页头或封面使用的方法，核对 Vite 接收方、Vue 挂载次数和 DOM 节点身份 |
| `npm run demo:klib` | 用 Kotlin 读取同一组库的 KLIB |
| `npm run idea:shelf` | 在隔离的 IntelliJ IDEA 2026.3 实例中打开书架 |
| `npm test` | 运行基础测试 |

## 文档

- [工程配置、Vite 与增量编译](docs/guide.md)
- [从 Kotlin 直接导入 JS、TS 与 npm](docs/transparent-imports.md)
- [让独立的 npm 包共享 Kotlin/JS 标准库](docs/shared-stdlib.md)
- [KVUE 书架的体积与热更新对照](benchmarks/kvue-stdlib.md)
- [按 Kotlin 文件输出 ESM 与 Vite 热更新](docs/per-file.md)
- [跨文件 ABI 失效与书架实测](docs/abi-invalidation.md)
- [源码文件变动与类成员 ABI](docs/source-tree.md)
- [Vite 成员级 HMR 和书架对照实验](docs/member-hmr.md)
- [TypeScript 类型推断](docs/type-system.md) · [生成声明文件](docs/typescript-exports.md) · [跨模块类型信息](docs/klib-projections.md)
- [IntelliJ IDEA 支持](idea/README.md) · [示例工程](examples) · [开发路线](ROADMAP.md)

## 许可证

[Apache License 2.0](LICENSE) · [第三方组件说明](THIRD_PARTY_NOTICES.md)
