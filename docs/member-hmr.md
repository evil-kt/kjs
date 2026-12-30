# Vite 按 Kotlin 类成员传播热更新

从 kjs 0.25.0-members.1 起，分文件开发模式默认启用成员筛选。以 KVUE 书架的 `LabelsForShelf` 为例，单独修改 `title` 的实现或签名时，浏览器只重载 `ShelfHeader`。单改 `cover` 只重载 `BookCover`。如果 `cover` 调用 `title`，再改 `title` 就需要更新两边。

## 试用

在安装好依赖的仓库根目录执行以下命令。独立模板包含本地 kjs、KVUE 和共享标准库包。

```sh
npm run pack:shelf:tree
tar -xzf release/kvue-vite-tree-starter.tar.gz
cd kvue-vite-tree
npm ci
npm run dev
```

开发服务通过 `vite.config.ts` 中的 `kotlinJs()` 加载插件。`kotlin.json` 已启用 `-Xir-per-file`。在书架中选择「在读」，搜索「海风」，打开「记录进度」并输入 197，保留草稿。将 `src/Presentation.kt` 的 `title` 改为下面的实现，保留 `cover`。

```kt
internal class LabelsForShelf {
    fun title(value: String): String = value + " ★"
    fun cover(value: String): String = value
}
```

页头末尾应出现星号，封面不重挂载。终端输出包含这两行。

```text
[kjs] HMR shelf.LabelsForShelf.title → HeaderTitle.mjs (skipped BookCover.mjs)
[vite] (client) hmr update /.kjs/dev/kotlin_shelf/shelf/ShelfHeaderKVueGenerated.mjs
```

还可以把 `title` 改为 `fun title(value: String, mark: String = "!"): String = value + mark`。这会多编译一个 Kotlin 调用方，Vite 仍只给页头发送更新。需要对照原来的行为时，在 Vite 配置中使用 `kotlinJs({ memberHmr: false })`。

## 更新如何传播

1. [MemberHmr.kt](../compiler/dev/MemberHmr.kt) 比较上次成功编译和当前 Kotlin PSI 中的方法声明与方法体。ABI 保持不变时也能识别实现变化。类内转调按修改前后的引用关系向调用方扩展，重载按方法名保守处理。
2. [SourceAbi.kt](../compiler/dev/SourceAbi.kt) 提供 K2 查找记录，按所属类和方法名核对调用方。仅在能确认接收者由调用处直接创建、调用范围与 K2 记录吻合时筛选。映射到 ESM 使用编译器给出的文件路径，无需匹配 JS 混淆名或硬编码组件名。
3. [Vite 插件](../tool/vite.mjs) 在 `hotUpdate` 中检查提供方的真实导入者，让共享模块缓存失效，确保新调用能加载最新实现。然后将需要更新的直接调用方交回 Vite，保留同批其他变化的模块。Vite 继续沿 ESM 查找接收更新的工厂。`title` 的传播路径为 `Presentation.mjs → HeaderTitle.mjs → ShelfHeader.mjs`。
4. [组件工厂](../tool/file-modules.mjs) 通过原生 `import.meta.hot.accept` 应用更新。插件在服务器选择传播起点，浏览器不会收到无关组件的 HMR 指令。共享类仍在一个 JS 文件中。Vite 可能在服务器标记其他导入者的转换缓存失效，这与浏览器执行组件代码或重建 DOM 是不同的操作。

当前适用范围为单文件中独立的普通无状态 final 类、无显式构造器、无属性和初始化块、直接构造后调用实例方法的场景。多文件一起编辑、修改导入或类头、存储实例、传递接收者、显式 `this`、动态访问、继承、含状态的类或存在无法核实的导入者时，回到模块级传播。Kotlin 重编范围继续由[成员 ABI](source-tree.md)决定。

## 经过重导出的 TS 函数

在按文件输出的开发工程中，[编译指纹](../tool/compile.mjs)可以使用 TS 6 对本地间接依赖生成的声明。仍监听、检查实际源文件。仅改实现且声明相同时复用 Kotlin 输出。新增重载或修改推断的返回类型会改变指纹。全局扩充、启用绑定插件的工程和第三方包继续按完整输入判断。

[script-hmr.mjs](../tool/script-hmr.mjs) 对只含普通函数的模块比较函数体，沿同一文件中的调用向上查找，再使用 Vite 的实际模块图穿过单一来源的具名重导出或 `export *`。最后核对 Kotlin 生成的具名导入，把真正受影响的 ESM 交给 Vite 传播。存在状态初始化、函数被作为值传递、命名空间、未知使用方、显式接受边界或循环时保留 Vite 原有传播范围。

运行 `npm run test:members`。书架通过 `publicLabels.ts` 分别向页头和封面提供两个函数。修改独立函数只收到对应组件的更新，修改公共函数同时收到两项。检查 TS 报错、修复、撤销、无整页刷新、更新后的模块内容及 Kotlin 文件时间戳。该回归通过真实 Vite WebSocket 执行，不测浏览器绘制或组件内部状态。

## 浏览器对照

[逐次 CSV](../benchmarks/kvue-members-browser.csv) 记录了 104 次更新。两组都使用同一版 kjs、Kotlin 2.5.0、KVUE 0.0.2、Vue 3.5.44、Vite 8.4.4 和 Node 23.11.0，在 macOS arm64 上依次运行。`module` 关闭 Vite 成员筛选，`member` 开启筛选。每组有 4 个场景，每个场景 13 次更新。各场景去掉第一次预热，取 12 次计时样本。组件次数包含预热。

| 场景 | 模块级重载 | 成员级重载 | 模块级中位数 | 成员级中位数 | 成员级 P90 |
| --- | --- | --- | ---: | ---: | ---: |
| 修改 `title` 方法体 | 页头和封面 | 页头 | 65.5 ms | 63 ms | 72 ms |
| 修改 `title` 参数及默认值 | 页头和封面 | 页头 | 66 ms | 72.5 ms | 78 ms |
| 修改 `cover` 方法体 | 页头和封面 | 封面 | 64.5 ms | 64.5 ms | 70 ms |
| `cover` 转调 `title` 后修改共享逻辑 | 页头和封面 | 页头和封面 | 60.5 ms | 61 ms | 67 ms |

最后一组的首次编辑同时建立转调关系，随后 12 次只改 `title`。计时从开始写文件到 Vite 客户端完成更新、Vue `nextTick` 后服务端收到回执，未测量屏幕绘制。两次独立运行的时间差很小，不能据此推断普遍提速。

成员模式中，前两组 26 次修改的封面模块执行、挂载、卸载、Vue 更新计数均为零，原 DOM 节点始终相同。单改 `cover` 的 13 次更新保留了页头。整个成员模式共重载页头 39 次、封面 26 次，对照组各 52 次。两组的每次回执都核对了页面实例、两处文字、筛选、搜索词、197 页草稿和焦点。观测代码只用于临时基准工程，独立模板不包含这些计数器。

## 复测

```sh
npm run test:members
KJS_SHELF_RESULTS=module.csv npm run bench:members:live -- 12 5331 --baseline
KJS_SHELF_RESULTS=member.csv npm run bench:members:live -- 12 5332
```

[自动集成测试](../integration/members.test.mjs) 直接检查 Vite WebSocket 的 `acceptedPath` 与接收更新的工厂，覆盖调用方更换方法、编译报错恢复、接收者传递和有状态类的回退。[浏览器实测](../scripts/bench-imports.mjs) 使用[相同修改序列](../scripts/shelf-tree.mjs)，按终端提示准备书架后按回车开始。
