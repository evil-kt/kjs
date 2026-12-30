# 在 TypeScript 中使用 Kotlin 草稿并跨语言重命名

kjs 从[仓内的 KMR 源码](../../docs/kmr.md#从源码构建-kmr)构建语言模型。在仓库根目录用 `npm run test:idea:kmr` 验证 `Book.title` 经 TS 的 `Pick` 返回 Kotlin 并进入 Vue 的 14 处引用。下面的原始示例保留 10 处引用，作为对照。

运行 `npm run test:idea:flow` 可进一步验证 [泛型与赋值示例](flow/Flow.kt) 中的 23 处引用，包括同源分支、覆盖赋值、提前返回和同名属性隔离。

运行 `npm run test:idea:calls` 可验证 [跨文件调用和闭包](calls/Calls.kt) 中的 `let`、`run`、`also`、自定义函数和捕获变量，合计 34 处 `Book.title` 引用。实验目录只在相应的隔离测试工程中加入 `src`。

运行 `npm run test:idea:higher` 可验证 [同一闭包的多次调用、传参和延迟执行](higher/Higher.kt)，合计 44 处 `Book.title` 引用。对比 `remember(current)` 和 `postpone(read)`，前者保存当时传入的值，后者在调用时读取 `current`。

运行 `npm run test:idea:containers` 可验证[集合与 Vue 响应式容器](containers/Containers.kt)中的 58 处引用。运行 `npm run test:idea:slots` 再加入 [Records.vue](slots/components/Records.vue)、[Kotlin 插槽](slots/RowSlots.kt)和 [TS 类型键](slots/keys.ts)，合计 65 处。测试会把这些目录复制到临时工程，不改写当前示例。详见[查找与重构范围](../../docs/kmr.md#集合vue-和作用域插槽)。

这个工程演示 IDEA 的原生跳转、查找用法、重命名和撤销。需要 IntelliJ IDEA 2026.3 和 Node.js 22.14+。在 kjs 仓库根目录执行 `npm ci` 和 `npm run idea:references`。如果使用解压后的独立示例，在本目录执行以下命令。

```sh
npm ci
npm run check
npm run idea
```

首次打开需信任本地工程，等待 Kotlin 导出声明和引用索引生成。无需运行 Vite。独立示例的 `kjs` 来自 `vendor` 中的本地 npm 包。

## 不保存就查看补全和检查

把 [Book.kt](src/Book.kt) 和 [catalog.ts](src/catalog.ts) 分栏打开。使用 IDEA 自带的 JavaScript 插件和工程里的 TypeScript 6。先在 `Book` 类里加一行，再在文件末尾加一个顶层导出。

```kotlin
// Book 类内
val edition get() = title.uppercase()

// Book 类外
@JsExport fun latestEdition(book: Book) = book.edition
```

在 `catalog.ts` 里利用现有的 `book`，输入 `book.` 或 `books.` 查看候选。

```ts
import * as books from "./Book.kt"

const first: string = book.edition
const second: string = books.latestEdition(book)
```

把 `title.uppercase()` 换成 `pages`，两处赋值都会报 TS2322。删除新增的属性和函数，TS 会改为报告 TS2339。撤销这些临时改动后可以继续下一组实验。`npm run check` 只读取磁盘内容。

## 查找、重命名与撤销

1. 在 [BookCard.vue](src/BookCard.vue) 模板的 `book.title` 上执行 **Go to Declaration**，应打开 [Book.kt](src/Book.kt) 中 `Book` 主构造器的 `val title`。在 `decorate(title)` 的 `decorate` 上执行同一操作，应跳到 [labels.ts](src/labels.ts) 的函数声明。
2. 在 `Book.title` 声明上使用 **Find Usages**。本例有 10 处静态引用，包含两个 Kotlin 用法、5 个 TS 用法、1 个 JS 用法和 2 个 Vue 用法。也可先在 [reader.js](src/reader.js) 顶部插入一行注释，不保存，等待索引刷新后再次查找。
3. 在下表任意入口的 `title` 上执行 **Refactor → Rename**（`Shift+F6`）。如果 IDEA 列出多个目标，选择 `Rename Kotlin property 'Book.title'`。输入 `displayName`，使用预览核对源码。关闭按纯文本或注释搜索，避免把同名字符串算进重构。
4. 检查 [catalog.ts](src/catalog.ts) 的 `Pick<Volume, "displayName">` 与 `book["displayName"]`。`const { title } = book` 会成为 `const { displayName: title } = book`，局部变量保持原名。`Album.title`、`summary.title`、`unrelated.title` 以及字符串 `"title"` 均保持原样。
5. 使用一次 **Undo** 恢复这五个源码文件，再用 **Redo** 重做。`@JsName("code")` 固定了另一属性的外部名，单独修改 `inventoryId` 的 Kotlin 名不会改写 `book.code`。

| 入口 | 可发起重构的位置 |
| --- | --- |
| [Book.kt](src/Book.kt)、[Reader.kt](src/Reader.kt) | 构造器的 `val title`、`read` 内的 `book.title` |
| [reader.js](src/reader.js) | `book.title` |
| [catalog.ts](src/catalog.ts) | `book.title`、`preview.title`、`book["title"]`、`Pick<Volume, "title">`、`const { title } = book` |
| [BookCard.vue](src/BookCard.vue) | `<script setup>` 内的 `props.book.title` 和模板中的 `{{ book.title }}` |

在 `catalog.ts` 末尾加入下面的函数，等待索引刷新，再试着重命名 `Book.title`。这次操作会被阻止，因为这个表达式也能访问 `Album.title`。

```ts
function titleOf(x: Volume | Album) { return x.title }
```

重构目标限定为 Kotlin 导出类的公开属性。`book.code` 可以跳回 Kotlin，但它的外部名称固定，因此没有 kjs 的改名选项。完全动态的访问和无法确定声明的字符串不参与编辑。JS、TS 或 Vue 自己声明的符号由对应的语言插件处理。`npm run check` 编译 Kotlin 并检查 JS 和 TS。Vue 脚本与模板的引用定位和修改由仓库中的 `npm run test:idea:references` 在真实 IDEA 的临时工程中验证。
