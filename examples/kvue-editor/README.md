# 在 IntelliJ IDEA 中直接打开 KVUE 书架

适用于 IntelliJ IDEA 2026.3（263 系列）、Node.js 22.14+。工程使用 npm 中的 KVUE 和随示例提供的 `@kjs-example/kvue-editor` 适配器。启用 IDEA 自带的 Java、Kotlin 和 JavaScript 插件，停用提供相同组件声明的 KVUE IDEA 插件。

## 安装

1. 打开 **Settings → Plugins → ⚙ → Install Plugin from Disk**，选择 `kjs-idea-0.0.5.zip`，按 IDEA 提示重启。
2. 在解压后的书架目录执行 `npm ci`。若安装脚本被禁用或缺少工具链缓存，再运行 `npm run setup`。首次准备可能需要联网。
3. 在 **File → Open** 选择包含 `kotlin.json` 和 `package.json` 的目录。只信任认可的工程，导入时会执行项目的 Node 插件和 KSP 处理器。
4. 索引完成后，状态栏显示 `kjs 0.0.5 · shelf`。点击查看项目实际使用的 CLI、Node 和依赖。若出现缺少依赖的提示，在安装完成后可通过 **Tools → Sync kjs Project** 重试。

`kvue-idea` 候选示例在 `vendor/` 中附带本地 kjs、KVUE 和匹配的标准库，便于公开发版前验证。普通应用仍由 kjs 管理标准库。无需执行 `kjs idea` 或启动 Vite。旧的 `kvue-stock-idea` 示例保留隔离启动命令 `npm run idea`。

## 验证投影和导航

在 `Shelf.kt` 中找到 `select(arrayOf("key")) { book -> book.key }`，把选择字段改成 `"key", "title"`。输入 `book.` 可以补全 `key`、`title`。访问 `book.author` 会报错。用 **Go to Declaration** 检查 `findBook`、`statusLabel` 和 `BookCover.kt` 的 `capitalize`，分别进入实际的 TypeScript、JavaScript 和 Vue 声明。

## 试一下未保存的编辑

分栏打开 `src/BookCard.kt` 和 `src/Shelf.kt`。以下操作无需启动 Vite。IDEA 可能在切出窗口时自动保存。

1. 在 `BookCard` 的其他属性旁加入 `@Prop(required = true) private val isbn: String by property()`。调用处会出现缺少 `isbn` 的提示，输入参数时可以补全 `isbn =`。
2. 在 `Shelf.kt` 的 `BookCard(...)` 中传入 `isbn = "978"`，错误消失。把属性类型改为 `Int` 检查调用方类型错误，然后撤销这两处修改。
3. 在 `onSaved` 上使用 **Go to Declaration**，应跳到 `BookCard.kt` 的 `@Emit saved`。给事件指定 `@Emit(name = "page-saved")`，调用处的名字变为 `onPageSaved`。
4. 将 `vModel = keyword` 改成 `vModel = "fixed"`，检查错误提示。将 `ShelfHeader()` 改成 `ShelfHeader { if (true) slot("header") { } }`，检查 Slot 位置错误。撤销后标红会消失。

用 `npm run dev` 启动书架，`npm run check` 和 `npm run build` 使用真实的 KSP 和编译器插件。运行前请恢复示例源码。

## 实验边界

IDEA 首次导入仍会运行 KSP。编辑中的组件声明保存在内存中，仅遮蔽对应 KSP 文件。适配器演示顶层组件的直接属性、事件、常见绑定和 Slot 位置检查。具名 TS 类型、结构赋值和有运行时构造器的 `is` 判断另见 native-store 示例。复杂继承和条件泛型仍有边界。命令行构建仍使用 kjs 原有的独立编译器。升级公开 npm 版会替换这份实验 CLI。
