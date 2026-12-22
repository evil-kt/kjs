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

## Kotlin 调用 TypeScript

书架的 [catalog.ts](examples/kvue-vite/src/catalog.ts) 提供了一个泛型查询函数。Kotlin 传入的字段列表决定回调中能访问哪些属性。

```kotlin
import dev.kjs.tables.select

val titles = select(arrayOf("key", "title")) { book ->
    book.title  // String
    // book.author 会报错，因为没有选择 author
}
```

反过来，TypeScript 可以通过 `virtual:kotlin` 导入 Kotlin 导出的函数，也可以直接使用 npm 包中的 `.mjs` 和 `.d.mts`。参见[同一份 npm 包的两个消费端](examples/klib)。

## 常用命令

在仓库根目录运行。

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 构建书架到 `examples/kvue-vite/dist/` |
| `npm run demo:ts` | 用 TypeScript 调用两个 Kotlin 库 |
| `npm run demo:klib` | 用 Kotlin 读取同一组库的 KLIB |
| `npm run idea:shelf` | 在隔离的 IntelliJ IDEA 2026.3 实例中打开书架 |
| `npm test` | 运行基础测试 |

## 文档

- [工程配置、Vite 与增量编译](docs/guide.md)
- [TypeScript 类型推断](docs/type-system.md) · [生成声明文件](docs/typescript-exports.md) · [跨模块类型信息](docs/klib-projections.md)
- [IntelliJ IDEA 支持](idea/README.md) · [示例工程](examples) · [开发路线](ROADMAP.md)

## 许可证

[Apache License 2.0](LICENSE) · [第三方组件说明](THIRD_PARTY_NOTICES.md)
