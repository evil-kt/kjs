# Kotlin 源文件变动与类成员 ABI

下文记录 0.24.0 的实验。0.25.0 加入了[成员级 HMR](member-hmr.md)，本例中修改 `title` 可以只更新页头。复测当前版本时，`bench:tree:live` 也会检查封面没有接收到这次更新。

从 kjs 0.24.0-tree.1 开始，启用 `-Xir-per-file` 的开发服务器可以在同一个编译环境中处理源码增删、移动和普通类成员变化。K2 负责确定需要重新解析的文件，JS 链接器负责更新导入和导出，Vite 通过实际 ESM 依赖找出接收更新的组件。此功能延续[跨文件函数 ABI](abi-invalidation.md) 的常驻 FIR 和 IR 模式。

## 运行独立书架

在装好依赖的仓库根目录执行以下命令。也可把压缩包复制到仓库外再解压。

```sh
npm run pack:shelf:tree
tar -xzf release/kvue-vite-tree-starter.tar.gz
cd kvue-vite-tree
npm ci
npm run dev
```

模板使用 `vite`、`vite build` 和 kjs 的共享标准库，复用原 KVUE 包和书架资源。新增的测试源码由 [shelf-tree.mjs](../scripts/shelf-tree.mjs) 写入临时副本。普通书架模板的启动方式保持不变。

书架中 `HeaderTitle.kt` 用 `decorate(Any)` 格式化标题。在 `src/Accent.kt` 中加入一个更具体的重载并保存。

```kt
package shelf

internal fun decorate(value: String): String = "★ " + value
```

页头应出现星号。将文件移动并改名为 `src/format/Moved.kt`，保留 `package shelf`。源文件名变化后，链接器会把 `HeaderTitle.mjs` 的导入改为 `./Moved.mjs`。再删除 `Moved.kt`，页头恢复使用 `decorate(Any)`。移除仍被必需的声明时，Vite 会在调用方显示[错误浮层](vite-diagnostics.md)，保留最后通过检查的产物。

`Presentation.kt` 中的 `LabelsForShelf` 有两个方法。将 `title` 改成下面的定义，保留 `cover`。

```kt
fun title(value: String, tag: String = "!"): String = value + tag
```

`HeaderTitle.kt` 调用 `title`，`BookCover.kt` 只调用 `cover`。K2 会编译 `Presentation.kt` 和 `HeaderTitle.kt`，无需编译 `BookCover.kt`。两个组件的 JS 都依赖 `Presentation.mjs`，因此在 0.24.0 的整模块模式中，Vite 会让页头和封面都接收更新。重载后组件内部的状态是否保留取决于 Vue 的挂载边界。

## 实现与出错恢复

- [工作线程](../tool/incremental.mjs) 每轮向编译器传递本环境的 Kotlin 源码和绑定及当前有效的 KSP 输出。JVM 将当前列表和上一轮成功输入比较。新增文件可以参与本轮解析，已删除文件会从本轮可见范围中排除。没有调用方的文件删除时，允许重编文件数为零。
- [SourceAbi.kt](../compiler/dev/SourceAbi.kt) 对照类声明、方法与属性签名。K2 的名字查找记录包含所属包或类型，能够区分不同类的同名成员。新增重载也会让之前查询过该名字的调用方重新选择候选。常见标量推断结果变化时，继续向下游传播。默认参数、成员删除和属性类型变更都有对应的回归测试。
- [FirWorkspace.kt](../compiler/dev/FirWorkspace.kt) 按路径维护当前有效的 FIR。未修改的声明可复用，旧源码路径从符号提供器和增量数据中移除。[IR 后端](../compiler/dev/Resident.kt) 同步替换类、方法、属性、默认参数和继承符号，防止之后的增量编译重新选中已删除成员。
- [FileEmitter.kt](../compiler/dev/FileEmitter.kt) 使用 Kotlin 自己的包名和文件名规则生成新 ESM。移动文件但保留声明时，可以复用调用方的 JS 片段重链接。只改目录且输出字节不变时，保留原有 JS。启用源码映射时，文件路径变化也可能更新映射文件。
- 新增或移除公开的标量 `@JsExport` 函数时，同时更新 JS 实现、导出模块、`.d.mts`、逐文件 `.d.kt.ts` 和 `kt-modules.json`。先检查新的 TypeScript 导入，再发布整批修改。保留旧 TS 导入而移动源文件会得到 `TS2307`，修正调用方即可继续。独立库的 `output.dir` 只清理同一目录下与上次生成内容一致的旧文件。
- [Vite 插件](../tool/vite.mjs) 使用 `hotUpdate` 处理创建、更新与删除。新建和删除事件有 24 ms 的短等待，以便把同一次移动观察为一个文件集合。移除过期模块的引用，交给 Vite 实际改写的 ESM。仅移动同名组件源码时可更新 Vue 的 `__file`，无需重新挂载。`api.lastBuildStats()` 保留最近一次实际编译的统计，包括 `added`、`removed`、`sourcePaths`、`outputs` 和 `deleted`。

## KSP 生成文件归属

分文件开发工程中，未提供组件 HMR 契约的处理器使用 [KSP 会话](../tool/ksp.mjs)。首次运行向 KSP 提供所有源文件，后续把变化和删除的源文件传给 KSP 自己的增量引擎。它负责依赖传播和恢复未变化的输出。每次运行都清空私有生成目录，避免把已删除输入的产物留给编译器。KSP 使用独立的源绑定，FIR 的二次改写不会反馈给它。

只有 KSP 的来源记录能关联全部 Kotlin 输出时才允许复用。聚合处理器、无来源输出、未知日志格式或与其他 HMR 处理器混用时重新构建。日志仅供判定与统计，不使用日志给出的路径写入磁盘。提供既有 HMR 契约的 KVUE 书架继续走组件更新路径。

[实际处理器测试](../integration/ksp.test.mjs)从本地 npm 包发现一个 [JVM 处理器](../integration/ksp/Generator.kt)。检查 `stats.ksp.owners` 和 `stats.ksp.processed`、生成源码、未动文件的时间戳和最终 JS 的执行结果。KSP 或 Kotlin 失败时，保留最后一次成功的生成文件和应用。工作目录里的缓存可能已经前移，失败后重新建立。

```sh
npm run build:cli
KJS_VERIFY_FIR=1 node --test integration/ksp.test.mjs
```

普通运行中一次单文件编辑只重编 `Book.kt` 和 `BookGenerated.kt`。本机本次用时约 1.4 秒，包含启动独立 KSP JVM。KSP 尚未常驻。开启上述全量对照时不做测速。

## 复测

```sh
npm run test:tree
npm run test:tree:verify
KJS_SHELF_RESULTS=./tree.csv npm run bench:tree:live -- 12 5321
```

[集成测试](../integration/tree.test.mjs) 包含删除在用文件、恢复、重复创建、目录移动、最后一个文件删除后重新添加、同名方法隔离、属性类型、重载和默认参数、导出与 TS 声明回滚、库输出清理。验证模式对有源码的分文件工程额外使用全量 K2JS 生成对照结果，检查文件集合和内容。性能测试关闭对照编译。

按终端提示打开书架，选择「在读」，搜索「海风」，在「记录进度」里输入 197 并保留焦点。回到终端按回车开始。工作线程耗时包含编译和发布。写入到回执的时间还包含文件监听、Vite 传输与 Vue 更新，截止客户端 `vite:afterUpdate` 和 `nextTick` 后的回执，不测量屏幕绘制。

## 书架浏览器实测

macOS arm64，Node 23.11.0，Kotlin 2.5.0，TypeScript 6.0.3，Vite 8.4.4，Vue 3.5.44，KVUE 0.0.2。每轮依次新增 `Accent.kt`、移动并改名为 `format/Moved.kt`、删除 `Moved.kt`、切换 `LabelsForShelf.title` 的默认参数类型。共 13 轮，每个场景剔除第一轮预热，保留 12 个样本。[原始记录](../benchmarks/kvue-tree-browser.csv)包含预热和各阶段耗时，单位为毫秒。

| 操作 | 本轮编译的 Kotlin 文件 | 工作线程中位数 | 文件操作至回执中位数 | P90 | 范围 |
| --- | --- | ---: | ---: | ---: | ---: |
| 新增更具体的重载 | `Accent.kt`、`HeaderTitle.kt` | 39.5 | 59.5 | 73 | 57–75 |
| 同包移动并重命名 | `Moved.kt` | 36.5 | 56 | 64 | 40–76 |
| 删除后改选已有重载 | `HeaderTitle.kt` | 41.5 | 86.5 | 96 | 74–98 |
| 修改共享类的方法签名 | `Presentation.kt`、`HeaderTitle.kt` | 46 | 70 | 73 | 58–84 |

52 次更新都命中常驻 FIR 和 IR，应用实例标识没有变化。每次都保留了「在读」、搜索词「海风」、未保存的第 197 页和输入焦点。页头重载 52 次，封面重载 13 次。移动时移除 `Accent.mjs` 并改写 `Moved.mjs` 和 `HeaderTitle.mjs`，其中调用方只做 JS 重新链接。另一个集成用例验证了只换目录、文件名和包名不变时，JS 内容及修改时间保持不变。

独立模板在仓库外通过 `npm ci`、`vite build`、`kjs check` 和 `tsc`。46 个中间 ESM 最终合并为一个 300,313 字节的 JS 文件，使用 Node gzip 压缩后为 77,161 字节。

## 当前边界

此次验证覆盖同一环境中的普通源码、简单公开函数、无显式父类型的普通非泛型 final 类、非伴生对象，以及不改变组件契约的私有辅助方法。成员变更按所属类型和名字追踪，同一名字的重载可能一起复查。仅移动同名、同包、内容不变的组件文件也可以复用已有工厂。

涉及类头、构造器、继承与重写、接口、数据类、复杂推断、常量、`inline`、跨 KLIB 或未知 KSP 处理器时仍可能重建。新增或删除需要生成工厂的 KVUE 组件、变更组件契约、重命名其实现文件也会走保守路径。开发会话保留之前的 128 轮重建上限。移动 Kotlin 源文件不会自动改写用户编写的 TypeScript 导入。
