# 原版 IDEA 中的 KVUE 书架

这是 kjs 的本地实验版，适配 IntelliJ IDEA 2026.3 的 Kotlin K2。独立示例包含书架、kjs 与 KVUE 的本地 npm 归档和单独的 `@kjs-example/kvue-editor` 适配器。使用 Node.js 22.14+，无需 Gradle 或额外安装 KVUE IDEA 插件。

## 运行

在解压后的 `kvue-stock-idea` 目录中运行以下命令。

```sh
npm ci --ignore-scripts
npm run setup
npm run idea
```

首次运行需要获取编译器和运行时。`npm run idea` 执行 `kjs idea`，使用原版 IDEA 和自带 Kotlin 插件，单独存放配置和索引。支持用 `IDEA_HOME` 指定安装路径，macOS 上指向应用的 `Contents`。该方式不会安装插件到你平常使用的配置中。

也可以先运行 `npm run setup`，在原版 IDEA 中选择 **Settings → Plugins → Install Plugin from Disk** 安装配套的 kjs 插件 ZIP，重启后打开项目的 `kotlin.json`。需要内置 Kotlin 插件，TS 编辑体验还需要 JavaScript 插件。只信任认可的项目，导入时会执行项目选择的 Node 插件和 KSP 处理器。不要同时启用提供相同虚拟声明的 KVUE IDEA 插件。

## 试一下未保存的编辑

分栏打开 `src/BookCard.kt` 和 `src/Shelf.kt`。以下操作无需启动 Vite。IDEA 可能在切出窗口时自动保存。

1. 在 `BookCard` 的其他属性旁加入 `@Prop(required = true) private val isbn: String by property()`。调用处会出现缺少 `isbn` 的提示，输入参数时可以补全 `isbn =`。
2. 在 `Shelf.kt` 的 `BookCard(...)` 中传入 `isbn = "978"`，错误消失。把属性类型改为 `Int` 检查调用方类型错误，然后撤销这两处修改。
3. 在 `onSaved` 上使用 **Go to Declaration**，应跳到 `BookCard.kt` 的 `@Emit saved`。给事件指定 `@Emit(name = "page-saved")`，调用处的名字变为 `onPageSaved`。
4. 将 `vModel = keyword` 改成 `vModel = "fixed"`，检查错误提示。将 `ShelfHeader()` 改成 `ShelfHeader { if (true) slot("header") { } }`，检查 Slot 位置错误。撤销后标红会消失。

用 `npm run dev` 启动书架，`npm run check` 和 `npm run build` 使用真实的 KSP 和编译器插件。运行前请恢复示例源码。

## 实验边界

IDEA 首次导入仍会运行 KSP。编辑中的组件声明保存在内存中，仅遮蔽对应 KSP 文件。适配器演示顶层组件的直接属性、事件、常见绑定和 Slot 位置检查。具名 TS 类型、结构赋值和有运行时构造器的 `is` 判断另见 native-store 示例。复杂继承和条件泛型仍有边界。命令行构建仍使用 kjs 原有的独立编译器。升级公开 npm 版会替换这份实验 CLI。
