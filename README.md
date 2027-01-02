# kjs

使用 npm 和 Vite 构建 Kotlin/JS 项目。kjs 让 Kotlin 和 TypeScript 在同一个工程里互相调用，也能把 Kotlin 库打包给这两种语言使用。

项目目前处于实验阶段，支持 TypeScript 6 和 Kotlin 2.5.0、2.4.21。

**0.0.9** 支持[虚拟 Kotlin 源文件](docs/binding-plugins.md#虚拟-kotlin-源文件)和[嵌入式 Kotlin 编辑](docs/embedded-kotlin.md)，新增 WebStorm 预览版插件。配套的 Vue 适配器可以直接从 `.vue` 构建，无需在 `src` 生成临时 `.kt`。本版还改进了 Windows 编译、KLIB 进程复用和增量预热。

Kotlin 2.5.0 的 ESM 工程默认按源文件生成 JS。Kotlin 和 JS 统一引用 `@evil-kt/stdlib`，最终由 Vite、Bun 或其他打包器进行 Tree Shaking。旧工程请移除 `output.stdlib`。详见[输出规则和书架实测](benchmarks/kvue-esm/README.md)。

从 0.0.4 起，CLI、Vite 和标准库制包使用[原版 Kotlin 编译器](docs/stock-compiler.md)。IDEA 2026.3（263 系列）可[从磁盘安装独立插件](idea/README.md#安装和使用)，直接打开包含 `package.json` 和 `kotlin.json` 的工程目录。从 [GitHub Releases](https://github.com/evil-kt/kjs/releases) 下载插件 ZIP 和 SHA-256 校验文件。CLI 与插件同版发布，已兼容的插件可继续使用。项目从 0.0.4 升至 0.0.5 时需要先升级一次插件以支持协议 2。也可运行 `npm run pack:idea:installed` 在本地生成插件和配套的 KVUE 书架。

WebStorm 2026.3 可使用 [kjs for Vue 预览版](experiments/webstorm/README.md)。从提供该插件的 Release 选择 `kjs-webstorm-<版本>.zip`。IDEA 用户请选择 `kjs-idea-<版本>.zip`。

## 从 npm 安装

```sh
npm install -D @evil-kt/kjs
npx kjs --version
```

应用只需安装 `@evil-kt/kjs`。kjs 依据 `kotlin.json` 通过 npm、pnpm、Yarn、Bun 或 Deno 按需获取与该版本精确匹配的 `@evil-kt/stdlib` 和 `@evil-kt/coroutines`，沿用项目的镜像和认证配置。详见[取包与缓存](docs/npm-release.md#项目如何取包)。

在 Vite 配置中通过 `import { kotlinJs } from "@evil-kt/kjs/vite"` 加载插件。`kotlin.json` 的 `compilerPlugins: ["kjs"]` 保持原样。

支持在 pnpm 和 Bun 的隔离工作区共享运行时。IDEA 可在状态栏切换重叠源码的分析环境，从 Kotlin 导入或调用点跳到 npm 声明或包内映射源码。用 `npx kjs why 'vue#Ref'` 可在终端查看声明位置。详见[工作区](docs/shared-stdlib.md#工作区)和[IDEA 导航](idea/README.md#npm-声明导航)。

[安装与最小项目](docs/npm.md) · [npm 构建和发布](docs/npm-release.md) · [KMP 注解包](packages/annotations/README.md) · [Maven Central 发布](docs/maven-release.md)

## 运行示例

需要 Node.js 22.14+ 和 npm，支持 macOS 与 Linux，Windows 可使用系统 JDK。kjs 默认依次检查 `JAVA_HOME` 和 `PATH` 中的 Java，优先使用本机的 Java 21 或更高版本。两者都不满足要求时，复用缓存或下载锁定的 JRE 21。Windows 下请在 `JAVA_HOME` 或 `PATH` 中提供 JDK 21，也可以通过 `java` 字段指定安装位置。

要固定编译用的 Java，可在 `kotlin.json` 中设置 `"java": "./tools/jdk-21"` 或 `"java": "/opt/jdk-21/bin/java"`。指定后不会自动切换 JVM。

```sh
git clone https://github.com/evil-kt/kjs.git
cd kjs
npm ci
npm run dev
```

打开终端显示的地址即可体验 [KVUE 书架](examples/kvue-vite)。试着在书卡里输入阅读进度，再修改 [ShelfHeader.kt](examples/kvue-vite/src/ShelfHeader.kt) 的标题。Vite 会更新页头，保留书卡的编辑状态。

开发时，Kotlin 编译失败会在 [Vite 原生错误浮层](docs/vite-diagnostics.md) 中显示源码和出错位置。在安装 kjs 插件的 IDEA 中打开同一工程后，点击位置即可跳到 IDEA 中对应的字符。

## JS 和 TypeScript 直接使用 Kotlin

kjs 默认导出当前模块手写源码中的公开声明。Kotlin 省略可见性时默认为 `public`，无需逐个添加 `@JsExport`。只给 Kotlin 使用的公开声明可以标记 `@JsIgnore`。

```kotlin
import dev.kjs.JsIgnore

class Book(val title: String)

fun current() = Book("海风来信")

@JsIgnore
fun cacheKey(book: Book) = book.title.lowercase()
```

```ts
import { Book, current } from "virtual:kotlin"

const book: Book = current()
console.log(book.title)
```

`internal` 和 `private` 继续遵守 Kotlin 可见性。旧文件可以用 `@file:dev.kjs.JsIgnore` 恢复仅显式导出。详见[导出和迁移规则](docs/typescript-exports.md#默认导出与主动隐藏)和[可运行示例](examples/interop)。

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

反过来，TypeScript 可以通过 `virtual:kotlin` 导入 Kotlin 导出的函数。默认也可以[按源码路径导入](docs/kt-imports.md)。独立发布的 npm 库则使用 `.mjs` 和 `.d.mts`，参见[同一份 npm 包的两个消费端](examples/klib)。

```ts
import { bookshelf } from "./App.kt"
```

## 让 TypeScript 直接操作 Kotlin 行对象

在仓库根目录运行 `npm run demo:store`。在[这个示例](examples/native-store)中，Kotlin 2.5.0 的 `ArrayList` 是 JS 数组子类。TS 直接使用原列表和公开属性，不需要逐行复制。Kotlin 的 `is Array<*>` 仍能区分数组和列表。

```kotlin
import local.store.default as BookStore

data class Book(val id: Int, var title: String)

val books = arrayListOf(Book(1, "Kotlin"))
val store = BookStore(books)
val title: String = store.find(1.0).title
```

还可以导入 TS 的 `interface`、类型别名和泛型类。运行 `npm run idea:store` 体验补全和错误检查。已保存的 Kotlin `Array<T>` 能传给 `readonly T[]`，调用可能改变数组长度的 API 时应使用元素兼容的 `ArrayList<T>` 或 `JsArray<T>`。详见[数组边界](docs/native-interop.md#静态数组类型)和[命名类型](docs/named-types.md)。

## Kotlin 和 TypeScript 共用 Map 与 Set

运行 `npm run demo:collections`。在[集合示例](examples/native-collections)中，Kotlin 创建的集合可以直接传给 TS 的 `Map<string, number>` 和 `Set<string>`。两端使用同一份存储。

```kotlin
val counts = mutableMapOf("kt" to 120.0)
val tags = mutableSetOf("kotlin")
addToShelf(counts, tags)  // TS 调用 counts.set 和 tags.add
check(counts["js"] == 90.0 && "javascript" in tags)
```

Kotlin 也能直接用 `catalog["kt"]?.title` 访问 TS 返回的 `Map<string, Book>`。`mapOf` 和 `setOf` 的只读限制会传到 TS。适用版本、键相等性和升级说明见[原生 Map 与 Set](docs/native-interop.md#原生-map-与-set)。

## 用 Kotlin 协程等待 TypeScript 的 Promise

运行 `npm run demo:coroutines` 试用[异步书架](examples/async-books)。Kotlin 显式等待请求，JS 可以直接 `await findBook(1)`。

```kotlin
import local.catalog.*

suspend fun findBook(id: Double): Book? =
    if (id == 0.0) null else fetchBook(id).await()

suspend fun visitBook(id: Double, visit: suspend (Book) -> Unit) {
    visit(fetchBook(id).await())
}
```

JS 调用 `await visitBook(1, async book => save(book))` 时，回调只收到 `book`。保存成功后，等待结果是 `undefined`。

同一个 TS 事件参数可以接收普通函数和挂起函数。IDEA 会补全 `book.title` 并检查不存在的字段。基础用法只需要 kjs。需要任务作用域、取消或 Flow 时，在对应的 `kotlin.json` 环境设置 `"coroutines": true`。kjs 会校验并合并所需的 KLIB。详见[协程与 Promise](docs/coroutines.md)。

## 在 IDEA 中实时编辑 Kotlin 和 TypeScript

运行 `npm run idea:references`，将 [Book.kt](examples/idea-references/src/Book.kt) 和 [catalog.ts](examples/idea-references/src/catalog.ts) 分栏打开。在 `Book` 类里添加 `val edition get() = title.uppercase()`，无需保存，TS 的 `book.` 就能补全 `edition`。把表达式改成 `pages`，`const text: string = book.edition` 会报类型错误。删除属性后，同一处会报找不到成员。无需运行 Vite。详见[实时导出和适用范围](docs/live-typescript.md)。

## 在 IDEA 中跨语言重命名

运行 `npm run idea:references` 打开[独立示例](examples/idea-references)。在 [Book.kt](examples/idea-references/src/Book.kt) 的 `Book.title` 上查找用法，或直接在 [Vue 模板](examples/idea-references/src/BookCard.vue) 的 `book.title` 上按 `Shift+F6`。如果 IDEA 提供多个目标，选 `Rename Kotlin property 'Book.title'`。重命名为 `displayName` 后，Kotlin、JS、TS 和 Vue 模板一起更新，`Album.title` 和解构出来的局部变量保留原名。需要 IntelliJ IDEA 2026.3，支持范围见 [IDEA 说明](idea/README.md#跨语言引用与原生重构)。

## 在 Kotlin 中调用 Vue 组件

运行 `npm run demo:bindings` 试用[混编示例](examples/vue-bindings)。[BookCard.vue](examples/vue-bindings/src/components/BookCard.vue) 声明 Props 和 `select` 事件，KVUE 的 `RenderFun` 直接使用组件。组件经过 Kotlin 变量赋值、泛型函数和容器后依然支持具名参数及回调补全。

```kotlin
import `components/BookCard.vue`.default as BookCard

// 在 RenderFun 中
val card = Holder(identity(BookCard)).value
card(book = findBook(2.0), onSelect = { book -> selected = book.title })
```

## 常用命令

在仓库根目录运行。开发版 CLI 和 IDEA 插件直接编译[仓内的 KMR 源码](docs/kmr.md#从源码构建-kmr)，无需 Gradle 或 Maven Local。联调时可通过 `KMR_HOME` 选择本地 KMR 工作树。

| 命令 | 用途 |
| --- | --- |
| `npm run build:cli` | 构建 CLI 和锁定版本的 KMR 模型 |
| `npm run build:idea` | 使用本机 IDEA 2026.3 构建独立插件 ZIP |
| `npm run build` | 构建书架到 `examples/kvue-vite/dist/` |
| `npm run demo:store` | 运行 Kotlin 列表和 TypeScript BookStore |
| `npm run demo:coroutines` / `npm run idea:coroutines` | 运行或在 IDEA 中打开异步书架 |
| `npm run pack:async-books` / `npm run pack:coroutines` | 打包独立书架工程或单独生成协程 npm 构件 |
| `npm run demo:collections` / `npm run idea:collections` | 运行或在 IDEA 中打开双向传递 Map、Set 的书架索引 |
| `npm run pack:collections` | 生成独立示例 `release/native-collections-starter.tar.gz` |
| `npm run pack:starter -- --store` | 生成 `release/native-store-starter.tar.gz`，含本地 CLI 和锁文件 |
| `npm run demo:ts` | 用 TypeScript 调用两个 Kotlin 库 |
| `npm run pack:bindings` | 打包 Kotlin 调用 Vue 组件的独立示例和本地插件 |
| `npm run test:exports` | 自动导出、隐藏、KLIB 隔离、重载命名冲突和开发期更新 |
| `npm run test:interop` | 跨包类型、双向引用、Vue 绑定和集合运行时 |
| `npm run bench:members` | 在书架副本上对照按模块和按文件输出的成员数、JS 体积与 gzip 大小 |
| `npm run bench:stdlib` | 对照标准库 ESM 整理前后由 Vite 裁剪的体积 |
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
| `npm run idea:references` | 打开实时 TS 声明和跨语言重构的 Book 示例 |
| `npm run pack:references` | 打包可以独立安装的 Book 示例 |
| `npm run test:idea:live` | 验证 Kotlin 未保存时的 TS 补全、类型错误和引用更新 |
| `npm run test:idea:diagnostics` | 验证投影错误的属性路径、字段差异和源码位置 |
| `npm run test:array` | 验证原生集合和数组读写限制 |
| `npm run test:collections` / `npm run test:idea:collections` | 验证原生 Map、Set、Vue 代理、Vite、KLIB 和 IDEA 检查 |
| `npm run test:snapshots` | 验证 TS 声明快照复用与 Vite 纠错恢复 |
| `npm run bench:idea:live` | 测量声明更新、补全、诊断和自动标红的延迟 |
| `npm test` | 运行基础测试 |
| `npm run test:integration` | 依次运行 CLI、KLIB、Vite、HMR 和语言互操作集成测试 |

## 文档

- [工程配置、Vite 与增量编译](docs/guide.md)
- [原生数组、对象和 ElTable 实测](benchmarks/native-interop/README.md)
- [从 Kotlin 直接导入 JS、TS 与 npm](docs/transparent-imports.md)
- [KotlinBinding、TsView 和 npm 绑定插件](docs/binding-plugins.md)
- [使用 Book 的 Kotlin 与 TypeScript 循环引用示例](examples/interop/README.md)
- [跨模块互操作、自动导出、同步迭代与运行时决策](docs/interop-round.md)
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
