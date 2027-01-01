# 跨文件 ABI 失效与 KVUE 热更新

本文记录 0.23.0 的实现和测量。0.24.0 进一步支持[文件新增、删除、移动与类成员失效](source-tree.md)。

kjs 0.23.0-abi.1 在已有的 `-Xir-per-file` 开发模式中加入了跨文件增量编译。这里的 ABI 指同一 Kotlin 编译环境中会影响调用方的声明，例如函数名、参数、默认值、可见性和推断出的返回类型。跨 npm 包的 KLIB 更新仍使用原来的环境失效策略。

## 上游包装类的方法体失效

从 0.0.6 开始，`@KjsInline` 的构造器、布局、转发链和属性访问器可能直接改变下游 JS。当前按 KLIB 完整内容摘要决定是否重建该环境。即使公开签名相同，只要二进制变化，受影响环境也会新建链接会话，重新提取转发规则。替换失败时保留上一份可执行产物。普通应用函数体修改仍可复用同一会话。

运行 `npm run build:cli && node --test integration/inline-invalidation.test.mjs`。用例把同一属性的实现从第一个 JS 字段换到第二个，加入不兼容的额外存储，修复后强制冷编译并撤销。每次在独立 Node 进程读取当前导出，避免 ESM 缓存干扰。后续若细化到成员级依赖，仍要覆盖不改变签名的转发方法体。

## 运行书架

使用已经打包的 `kvue-vite-imports-starter.tar.gz`，或者在装好依赖的仓库根目录执行以下命令。

```sh
npm run pack:shelf:imports
tar -xzf release/kvue-vite-imports-starter.tar.gz
cd kvue-vite-imports
npm ci
npm run dev
```

这个模板沿用 [KVUE 书架](../examples/kvue-vite/README.md)，使用 kjs 共享标准库和 [Vite 直接导入 Kotlin](kt-imports.md)。当前浏览器 ESM 工程默认启用分文件编译。请使用默认的常驻 FIR 和 IR。

打开书架，选择「在读」，搜索「海风」，点「记录进度」并输入 197。保留未保存的草稿，然后按顺序尝试下列修改。

1. 在 [Labels.kt](../examples/kvue-vite/direct/src/Labels.kt) 新增 `internal fun badge(text: String): String = "★ " + text`，保存。这个新名字尚无调用方，只有 `Labels.kt` 需要编译。
2. 在 [HeaderTitle.kt](../examples/kvue-vite/direct/src/HeaderTitle.kt) 的 `package` 后加入 `import shelf.badge as decorate`，把函数体改为 `decorate(formatLabel("私人阅读空间"))`。只有 `HeaderTitle.kt` 需要编译。Kotlin 的 JS 链接器还要在 `Labels.mjs` 中补上跨文件导出，使用先前缓存的 JS 片段即可。
3. 在 `Labels.kt` 中保留 `badge`，替换原来的 `formatLabel` 定义。

```kt
internal fun formatLabel(text: String, suffix: String = "!"): String =
    text.trim() + suffix
```

此时可在终端看到类似的日志。

```text
[kjs] FIR resident (18/21 files reused, …)
[kjs] IR resident (…)
[kjs] ABI shelf.formatLabel → Labels.kt, BookCover.kt, HeaderTitle.kt → Labels.mjs, BookCover.mjs, HeaderTitle.mjs
```

`BookCover.kt` 和 `HeaderTitle.kt` 直接调用了 `formatLabel`。`headerTitle()` 返回类型仍为 `String`，因此无需重新编译它的调用方 `ShelfHeader.kt`。Vite 会沿 ESM 依赖继续向上查找，最终热替换页头和封面。

删掉 `suffix` 的默认值，调用方会出现缺少参数的诊断。编译失败时浏览器继续使用上一次成功的产物。撤销或修复后可继续热更新，详见 [Vite 原生错误浮层](vite-diagnostics.md)。

## 哪些文件需要重编

- [SourceAbi.kt](../compiler/dev/SourceAbi.kt) 对照 Kotlin PSI 声明，用 K2 的 `LookupTracker` 记录文件查找过的包和名字，并补充显式导入、别名和同名声明。增删重载时，旧调用可能改选其他候选函数，所以需要重新检查查找过该名字的文件。不同包的同名函数保持独立。
- [FirWorkspace.kt](../compiler/dev/FirWorkspace.kt) 将失效文件一起解析，保留未修改文件的最新 FIR。常见推断返回类型变化时，继续纳入下一层调用方，直到没有新的受影响文件。内部声明的可见性单独处理，避免旧会话里的重载再次参与选择。
- [Resident.kt](../compiler/dev/Resident.kt) 先登记本批 IR 中的声明归属，再解析调用，允许调用文件排在声明文件之前。后续编辑使用新符号及默认参数。
- [FileEmitter.kt](../compiler/dev/FileEmitter.kt) 比较新旧 JS 模块的导入、导出及符号绑定。首次或最后一次跨文件引用可能要求提供方增删 ESM 导出。若提供方的 Kotlin 源码没有失效，直接用缓存的 JS 片段重新链接。
- [Node 工作线程](../tool/incremental.mjs) 比较最终文件内容，只替换真正变化的文件。已有 JS 导出模块的简单 `@JsExport` 签名变化会同时重新生成 `.export.mjs` 与 `.export.d.mts`，发布前检查 TypeScript。若 TS 拒绝新签名，保留上一版 JS 和声明，可以只修复 TS 调用再发布。
- [Vite 插件](../tool/vite.mjs) 把一批变动的 ESM 一次性交给 Vite 模块图。HMR 的接收方由 Vite 选择。应用不需要自行维护组件依赖表。`kotlinJs()` 返回的插件可通过 `api.lastBuildStats()` 读取最近一轮的编译统计。

## 实测

环境为 macOS arm64、Node 23.11.0、Kotlin 2.5.0、TypeScript 6.0.3、Vite 8.4.4、Vue 3.5.44 和 KVUE 0.0.2。每组修改 13 次，首轮预热，保留 12 次。上次回执后等待 180 ms 再修改。所有修改都发生在同一个 Vite 和浏览器会话中。工具链已缓存，首次开发编译为 12.863 秒，未计入下表。

[逐轮 CSV](../benchmarks/kvue-abi-browser.csv) 同时记录了实际编译文件、磁盘改写文件和浏览器收到的模块。耗时单位为毫秒。主指标从开始写入源码到 Vite 客户端完成本批更新、Vue `nextTick` 后服务端收到回执为止，包含文件监听通知和浏览器往返。未测量屏幕绘制。

| 场景 | K2 编译文件数 | 改写产物 | 写入到回执中位数 | P90 | 范围 |
| --- | ---: | --- | ---: | ---: | ---: |
| 新增普通顶层函数并在本文件调用 | 1 | `Labels.mjs` | 75.5 | 83 | 68–86 |
| 只切换显式导入的目标，保留别名 | 1 | `HeaderTitle.mjs` | 52 | 60 | 47–63 |
| 切换到此前未跨文件导出的函数 | 1 | `HeaderTitle.mjs`、`Labels.mjs` | 49.5 | 55 | 44–59 |
| 修改共享函数的参数列表和默认值 | 3 | `Labels.mjs`、`BookCover.mjs`、`HeaderTitle.mjs` | 100 | 108 | 92–110 |
| 修改已有 `@JsExport` 函数的参数类型 | 1 | `WindowTitle.mjs`、`WindowTitle.export.mjs` 及其声明 | 83 | 91 | 75–93 |

| 场景 | Kotlin 前端中位数 | JS 后端中位数 | 工作线程中位数 | Vite 收到事件至回执中位数 |
| --- | ---: | ---: | ---: | ---: |
| 新增函数 | 27.5 | 11 | 55.5 | 64 |
| 切换导入 | 12.5 | 4 | 32.5 | 39 |
| 补跨文件导出 | 6.5 | 7 | 29 | 37 |
| 共享签名 | 46.5 | 16 | 77.5 | 88 |
| 公开签名 | 9 | 8 | 65.5 | 71.5 |

65 次更新都复用了 FIR 和 IR，没有整页刷新。每次都核对了页头、封面、筛选、搜索词、197 页草稿和输入焦点。浏览器记录了 52 次页头重载和 39 次封面重载。最后 13 次由 `main.ts` 直接接收 `WindowTitle.export.mjs` 的更新，浏览器标题同步变化。Vite 按 ESM 模块传播变化，所以给 `Labels.mjs` 补充导出时，引用该模块其他函数的封面也会更新。

## 复测和边界

```sh
npm run test:abi
npm run test:abi:verify
KJS_SHELF_RESULTS=./abi.csv npm run bench:abi:live -- 12 5312
```

[ABI 集成测试](../integration/abi.test.mjs) 还验证了跨包同名函数、重载重选、推断类型传递、错误恢复，以及 JS 或声明文件未发生变化时的时间戳。`test:abi:verify` 会再运行独立的 Kotlin 前端与 JS 链接器，按字节对照产物，耗时不用于测速。[浏览器脚本](../scripts/bench-imports.mjs) 按[修改序列](../scripts/shelf-abi.mjs)交替使用不同签名和别名，并检查实际显示结果。按终端提示准备草稿后按回车开始。

## 星号导入和主构造器

- 内部顶层函数增加或删除 `import preferred.*` 时，K2 重新解析受影响的文件，并比较实际标量返回类型。查过的名字也登记到其他星号导入的包。新重载即使上次不存在，仍能让原调用重选。移除最后一个包来源时在新会话检查，诊断失败后继续使用原会话。
- 对稳定的非导出普通类，分别追踪标量主构造器和 `val`、`var` 生成的成员。新增默认参数要复查 `Book(...)`、导入别名和 `::Book`。仅接收另一个函数返回的 Book 实例不触发构造器重编。修改属性类型时还要复查属性读取方。存在类型别名时保留较宽的类依赖。
- 运行 `npm run test:abi:verify`。构造器样例有 6 个文件，新增默认参数重编 3 个，修改已读属性的类型重编 4 个。星号导入样例有 5 个文件，新增适用重载重编 2 个，移除导入后再新增重载只重编定义文件。两个样例都检查编译出错时的上一版产物和恢复后的执行结果。

导出类、继承与重写、影响插件输入的导入、复杂投影和跨 KLIB 变化仍可能重建。K2 按名字记录候选，同一名字的多个重载可能一起复查。常驻后端保留原有的 128 轮重建上限。被 Vue 重新挂载的组件仍可能重置自身状态。
