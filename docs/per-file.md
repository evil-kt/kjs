# Kotlin 按文件输出 ESM 与 Vite 热更新

本文记录 0.20.0 的首轮实验。0.21.0 进一步支持[直接导入 `.kt` 和普通函数的热更新](kt-imports.md)，组件工厂通过 `hot.accept` 接收实现模块的更新。下文的日志路径和数据对应首轮版本。

书架在启用 `-Xir-per-file` 和 [共享标准库](shared-stdlib.md) 后，修改 `ShelfHeader.kt` 的组件逻辑只需要编译这一个 Kotlin 文件，替换 `ShelfHeader.mjs`，再由 Vite 把更新发给浏览器。实测从开始写入源码到 Vue 完成 DOM 更新并返回回执，中位数为 74 ms。封面组件为 75.5 ms。

## 运行独立书架

从安装好依赖的仓库根目录执行。生成的压缩包可以复制到其他目录独立使用。

```sh
npm run pack:shelf:files
tar -xzf release/kvue-vite-files-starter.tar.gz
cd kvue-vite-files
npm ci
npm run dev
```

在浏览器中选择「在读」，搜索「海风」，打开「记录进度」，输入 197 并保留草稿。将 `src/ShelfHeader.kt` 中的 `"私人阅读空间"` 改为 `"edition 8".uppercase()`，或将 `src/BookCover.kt` 中处理副标题的表达式改为 `subtitle.uppercase() + " · 8"`。Vite 日志应显示对应组件的 `.mjs` 路径。检查新文案、筛选条件、搜索框、焦点和未保存的页码。可另外运行 `npm run check` 和 `npm run build`。

仓库内的 [KVUE 示例](../examples/kvue-vite) 和分文件模板现在都默认按文件生成 ESM。Kotlin 2.5.0、ES2015 及以上目标通过 `@evil-kt/stdlib/per-file` 访问标准库构造器。最终的代码裁剪由 Vite 负责。迁移时删除 `output.stdlib`，无需手动添加 `-Xir-per-file`。详见[新版对照](../benchmarks/kvue-esm/README.md)。

## 从保存源码到组件重载

1. 冷启动时，[FileEmitter](../compiler/dev/FileEmitter.kt) 从 Kotlin 的 `JsPerFileCache` 读取实际源码路径、输出模块名和跨文件引用。书架的开发产物有 88 个 `.mjs` 和 2 个 `.d.mts`，包含应用、生成代码和依赖。`shelf.mjs` 是稳定的入口。
2. 组件实现变更时，常驻 FIR 复用 17 个文件中的 16 个，常驻 IR 后端只生成变更文件的 JS。符号引用变化时重新解析跨文件依赖，检查现有模块是否已导出所需符号。单纯改动可识别的文案时，直接替换编译器记录的字符串位置，跳过 Kotlin 编译。
3. [开发构建](../tool/incremental.mjs) 原子替换目标模块。测试逐轮比较开发目录内所有 `.mjs`、`.d.mts` 的 inode 和纳秒修改时间，检查编译器报告的源文件及输出路径。默认关闭源码映射。启用后，对应的 map 也可能更新。私有编译缓存不在文件计数内。
4. [Vite 插件](../tool/vite.mjs) 将对应的真实 ESM 模块交给 Vite 模块图。组件模块通过 `import.meta.hot.accept` 接收更新，借助 `hot.data` 让已有 KSP 工厂取得最新组件类。[Vue 桥接代码](../tool/file-hmr-client.mjs) 只对变更组件调用 `reload`，在 `nextTick` 后回执。应用仍从 `virtual:kotlin` 导入，组件间依赖通过 ESM 导入连接。

本轮页头和封面更新分别只写入以下两个路径中的一个。

```text
.kjs/dev/kotlin_shelf/shelf/ShelfHeader.mjs
.kjs/dev/kotlin_shelf/shelf/BookCover.mjs
```

最后一轮的模块分别为 5,491 和 6,696 字节，入口为 257 字节。按模块输出的对照组每次更新 90,445 字节的 `shelf.mjs`。这些大小取自 Vite 转换前的磁盘文件，网络传输量另计。

## 实测结果

两组共用 `@evil-kt/stdlib`、KVUE 0.0.2、Vue 3.5.44、Vite 8.4.4、Kotlin 2.5.0 和同一套书架源码。环境为 macOS arm64、Node 23.11.0，工具链已缓存。`shared` 表示按模块输出，`file` 表示按文件输出。

### 浏览器热更新

[浏览器原始记录](../benchmarks/kvue-files-browser.csv) 包含 54 次更新，每种模式 27 次。每组先预热一次，再采集 8 次，上轮回执后等 180 ms 再写入。单位为 ms，主指标从调用 `writeFileSync` 到服务端收到 Vue `nextTick` 回执，包含文件系统通知和本地浏览器往返。没有测量屏幕绘制。

| 修改内容 | 按模块中位数 | 按文件中位数 | 按文件范围 | Vite 收到变更至回执的中位数，按模块 → 按文件 |
| --- | ---: | ---: | ---: | ---: |
| 页头文案 | 42.5 | 44.5 | 41–51 | 31 → 31 |
| 页头 Kotlin 表达式 | 101 | 74 | 66–85 | 88.5 → 61.5 |
| 封面 Kotlin 逻辑 | 99 | 75.5 | 68–86 | 86.5 → 64 |

分文件组的 Vite 日志记录了 18 次 `ShelfHeader.mjs` 和 9 次 `BookCover.mjs` 更新。两组均保留了「在读」、搜索词「海风」、页码草稿 197 和输入焦点。两组首次开发构建分别为 11,421 ms 和 11,516 ms，各采集一次。主要收益来自预热后的 Kotlin 逻辑修改，文案与冷启动未观察到提速。

### 编译工作线程与生产构建

[工作线程原始记录](../benchmarks/kvue-files-compiler.csv) 包含 78 条记录。每组剔除 1 次预热，保留 12 次，交替改变两种模式的执行顺序。统计从开始写入源码到工作线程返回的耗时，单位为 ms。两次实验独立运行，机器负载也有差异，不能用浏览器时间减去本表数字估算 Vite 的开销。

| 修改内容 | 中位数，按模块 → 按文件 | P90，按模块 → 按文件 | JS 后端中位数，按模块 → 按文件 |
| --- | ---: | ---: | ---: |
| 页头文案 | 15.5 → 13 | 20 → 21 | 跳过 |
| 页头 Kotlin 表达式 | 104.5 → 86 | 144 → 120 | 23 → 12 |
| 封面 Kotlin 逻辑 | 108.5 → 87.5 | 130 → 104 | 28 → 18.5 |

生产构建时分文件组有 39 个中间 ESM 和 2 个声明文件。Vite 最终生成一个 JS 包，两组都只包含一份共享运行时。

| 生产产物，字节 | 按模块 | 按文件 |
| --- | ---: | ---: |
| JS | 300,576 | 299,756 |
| JS gzip | 77,100 | 77,003 |
| HTML、CSS 与 JS 各自 gzip 后合计 | 80,890 | 80,795 |

## 复测

从仓库根目录依次运行。两个 `live` 命令分别启动临时书架。按终端提示打开页面，设置筛选和未保存的草稿后按回车开始，检查最终结果再按回车结束。

```sh
npm run test:files:verify
npm run bench:files
npm run bench:shelf:live -- shared 8 5292
npm run bench:shelf:live -- file 8 5293
```

[集成测试](../integration/files.test.mjs) 另外覆盖独立库跨文件导入、`jsinfer` 泛型声明、共享 `Pair` 类型身份、交替修改两个组件、编译报错与修复、声明变更。`test:files:verify` 启用独立的 K2JS 对照编译，测速时关闭。使用 `KJS_SHELF_RESULTS` 指定文件路径可保存 `bench:files` 的 JSON 结果。

## 当前边界

- 单文件热更新适用于能定位到单个 KVUE 组件模块且外部契约稳定的修改。Kotlin 仍负责符号解析和增量编译，Vite 负责已生成的 ESM 依赖图和热替换。被重载组件自己的局部状态可能重置。
- 文件增删、声明或共享代码变化、跨文件新增导出、多文件一起改动以及缺少可接收更新的组件边界，都可能触发重建或整页刷新。编译报错时保留上次成功产物，修复后可以继续增量更新。
- 首次调用标准库函数时，IR 可能尚未载入其声明。仅改一个文件的实现且外部契约稳定时，kjs 可以保留 JVM 和 FIR 会话，将待提交的 IR 序列化到 KLIB，再用 Kotlin 的正常链接器加载缺失符号。日志显示 `FIR archive` 和 `IR rebase`，附带缺失的声明签名。后续调用通常回到 `IR resident`。
- 重链接只复用共享标准库的磁盘缓存。应用和插件依赖重新参与降级，以恢复 `@KjsInline` 等转换。发布前检查源文件映射、模块集合、声明和其他文件内容。仅实现文件及汇总入口允许变化，其他情况安全重建。这个过程仍有链接开销。
- [首次引用用例](../integration/new-symbol.test.mjs)覆盖普通常量修改、首次和再次引用 `String.takeLast`、撤销以及内联函数 `let`。运行 `npm run test:abi:verify` 可将各轮输出与独立编译逐字节比较。
- `-Xir-per-file` 决定中间产物的划分。Kotlin 还可能生成 `.export.mjs`、`.export.d.mts` 和汇总入口。独立库发布时要包含整个输出目录。
