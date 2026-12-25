# 拾页 · Kotlin 调用 Vue 单文件组件

这个示例使用 KVUE 0.0.2 原有的 KLIB、KSP 和编译器插件。`adapter` 是独立的 kjs 示例插件包。Vue 组件和浏览器 HMR 由 `@vitejs/plugin-vue` 处理。

## 启动

在独立模板根目录使用 Node.js 22.14+ 和 npm 执行以下命令。第一次构建会准备 JRE 和 Kotlin 工具链。

```sh
npm ci
npm run dev
```

从 kjs 仓库运行时，在仓库根目录执行 `npm ci`、`npm run demo:bindings`。在示例目录运行 `npx kjs idea` 可使用配套的 IntelliJ IDEA 2026.3 分析环境。

## 试用

[App.kt](src/App.kt) 直接导入 [BookCard.vue](src/components/BookCard.vue) 的默认导出。三个按钮分别验证直接调用、经过变量与泛型容器的调用，以及函数返回值调用。点击任意一本书，Vue 发出 `select`，Kotlin 回调更新页面下方的书名。

```kotlin
import `components/BookCard.vue`.default as BookCard
import local.catalog.findBook

// 在 RenderFun 中
val card = BookCard
val holder = Holder(identity(card))
holder.value(book = findBook(2.0), onSelect = { book -> selected = book.title })
```

- 在 `holder.value(` 内触发补全，可看到 `book`、`disabled`、`onSelect`。在回调内输入 `book.`，会列出 `author`、`id` 和 `title`。
- 删除必填的 `book`、给 `disabled` 传入字符串、读取 `book.email` 或在没有 `RenderGroup` 的位置调用组件，均会触发 Kotlin 检查。
- 修改 Vue 模板文字，Kotlin 产物可复用。把 `disabled?: boolean` 改为 `disabled?: string`，原来的 Kotlin 布尔实参会报错。还原后可以继续编译。
- 用 `npm run build` 生成生产包。`npm run check` 检查 Kotlin 与 TS，SFC 只提取类型宏，未包含完整 Vue 模板类型检查。

[vue.mjs](adapter/vue.mjs) 提取 `<script setup lang="ts">` 的类型式 Props、元组事件、泛型参数、Slots、Expose 和模型。[kvue.mjs](adapter/kvue.mjs) 声明 Kotlin 调用签名和 KVUE 渲染适配。示例保留原始组件引用。插件在本地 Node 进程运行，仅打开可信工程。
