# 书架 HMR 测量

[默认分文件输出与外部 Tree Shaking](kvue-esm/README.md)记录 KVUE 书架最终体积、浏览器 HMR 以及脚本和采样数据。

[Vite 成员级 HMR](../docs/member-hmr.md)对照相同代码开启与关闭成员筛选的结果。[104 次浏览器记录](kvue-members-browser.csv)包括实际接收更新的模块、模块执行次数、Vue 生命周期计数及 DOM 节点是否保留。

[文件集合与类成员](../docs/source-tree.md)使用同一浏览器会话反复新增、移动、删除 Kotlin 文件，并切换共享类的方法签名。[逐轮记录](kvue-tree-browser.csv)区分 K2 重编、JS 改写、旧文件移除和 Vite 接收方。

[跨文件 ABI 失效](../docs/abi-invalidation.md)覆盖新增顶层函数、切换导入、首次引用其他文件的函数、修改函数签名和 TypeScript 消费的公开签名。可在[逐轮记录](kvue-abi-browser.csv)中对比 K2 编译文件、磁盘产物与 Vite 接收更新的模块。

[直接导入 Kotlin 与跨语言热更新](../docs/kt-imports.md)记录了 65 次浏览器更新，包括普通函数、共享函数、TS 接收 Kotlin 模块，以及 Kotlin 和 TS 双向依赖。[浏览器回执](kvue-imports-browser.csv)与[编译器数据](kvue-imports-compiler.csv)来自同一轮测量。

[按模块与按文件输出对照](../docs/per-file.md)在共享标准库下测量单个 Kotlin 文件的编译、Vite 模块更新与浏览器回执。[内联与共享标准库对照](kvue-stdlib.md)使用相同书架源码，对比三组生产包、常驻增量编译与实际浏览器热更新。下文保留早期编译器的历史数据。

测试使用 macOS arm64、Node 23.11.0、Kotlin 2.5.0、Vue 3.5.44 和 Vite 8.4.4。本机浏览器连接 `127.0.0.1` 上的开发服务。Node 使用缓存的私有 JRE 21，设置 `KJS_OFFLINE=1`，将 `JAVA_HOME`、`GRADLE_USER_HOME` 和 `KVUE_HOME` 指向空位置。

## 常驻 FIR 和 JS IR · 0.8.0

[本轮 54 条原始记录](kvue-resident-fir.csv)与下面 0.7.0 的页头和封面使用相同的源码修改序列、筛选、草稿和浏览器回执。每次检测到上一轮回执后再等 180 ms，写入下一个版本。使用同一开发会话，先改页头 36 次，再改封面 18 次。撤销和恢复书架数据的操作不计入样本。

第一轮建立了包含 17 个文件的项目 FIR Session，其中有 7 个应用源码文件、6 个 KSP 生成文件、2 个 JS 绑定文件、1 个投影声明文件和 1 个 HMR 桥接文件。冷构建 93.054 秒，未计入热更新。热更新期间每轮重用其中 16 份已解析 FIR，排除正在修改的文件，使用新建的短期源码 Session 解析改动。全部 54 轮都记录了 `FIR resident`、`IR resident` 和单个编译文件，磁盘上完整 KLIB 的修改时间没有变化。

| 场景 | 前端中位数 | JS 后端中位数 | DOM 回执中位数 | 回执 P90 | 回执范围 | 300 ms 以内 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 页头表达式 | 41.5 ms | 26 ms | 107 ms | 207 ms | 83–532 ms | 34 / 36 |
| 封面逻辑 | 52 ms | 38 ms | 123 ms | 200 ms | 80–475 ms | 17 / 18 |
| 合计 | 44 ms | 28 ms | 110.5 ms | 203 ms | 80–532 ms | 51 / 54 |

`view_ms`、`resolve_ms`、`convert_ms` 和 `serialize_ms` 分别计量建立符号视图、解析与类型检查、FIR 转 IR、预处理与单文件 IR 序列化。`frontend_ms` 从编译服务收到请求开始，包含 PSI 声明核对。`link_ms` 为 JS 后端用时。分段时间由 JVM 取整到毫秒，0 表示不足 1 ms。各列独立求中位数，P90 取升序第 `ceil(0.9 × n)` 个样本。

`vite_to_vue_ack_ms` 从 Vite 收到文件变更算起，直到收到 Vue `nextTick` 后的回执，与上一版口径相同。`write_to_ack_observed_ms` 从测试程序调用 `writeFileSync` 算起，包含文件系统事件投递、日志写出和约 10 ms 一次的轮询。后者的中位数是 155 ms，P90 为 252 ms，范围是 93–736 ms。两种计时都未测量屏幕绘制。每组操作后，浏览器实际显示了最终表达式的结果，输入框焦点与未提交的 167 页均保留。

`npm run test:fir` 在临时副本中从相同源码分别执行常驻和常规编译，逐字节对照应用 JS 和声明。它包含额外编译，不用于测速。`KJS_RESIDENT_FIR=0 npm run bench:hmr` 可关闭项目 FIR 复用并保留常驻后端，`npm run bench:hmr` 则使用默认配置。两者只测工作线程构建。

## 常驻 JS IR 后端 · 0.7.0

[本轮逐次数据](kvue-resident-ir.csv)来自新启动的 Vite 进程，首次建立缓存用了 107.2 秒。初次连接记录了 5 个模块、22,476 个符号。下面的 54 次变更都命中 `IR resident`，每次都有 K2 前端编译、KLIB 写入、JS 后端转换、Vite 推送和 Vue DOM 回执。没有使用 `text` 更新。测速时关闭了额外的 K2JS 对照编译。

| 场景 | 次数 | KLIB 中位数 | JS 后端中位数 | 回执中位数 | 回执 P90 | 一秒以内 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 页头表达式 | 36 | 673.5 ms | 95 ms | 813 ms | 1,220 ms | 29 |
| 封面逻辑 | 18 | 583.5 ms | 175.5 ms | 797.5 ms | 1,189 ms | 14 |
| 合计 | 54 | 628 ms | 140.5 ms | 813 ms | 1,189 ms | 43 |

`read_ms` 记录打开本轮应用 KLIB、读入并绑定单个文件 IR 的时间。`lower_ms` 包含 IR 转换和生成 JS 片段，`emit_ms` 包含片段序列化、跨模块引用处理和写出。各列分别取中位数，P90 采用按升序第 `ceil(0.9 × n)` 项。`vite_to_vue_ack_ms` 包含工作线程构建和本地浏览器往返，不含文件系统通知前的等待和屏幕绘制。

页头的 36 次修改沿用下方 0.6.0 相同的两组输入。浏览器最终显示 `AFTER WARMUP 24`。随后切回全部书目，重新在第一张卡中输入 167，保留页头最后一次修改。依次把 `BookCover.kt` 的副标题表达式换为下列六项，循环三次。

```kotlin
subtitle.uppercase()
subtitle.lowercase()
if (title.length > 2) subtitle.uppercase() else title
subtitle + " · " + title.length
subtitle.lowercase() + " / " + (title.length + 1)
title + " · " + subtitle.uppercase()
```

每轮写入前等待上一次回执。最后六个封面都显示书名和大写副标题，草稿和输入焦点保留。还原封面、还原页头两次操作不计入样本。0.6.0 的封面测试只有两次且改动内容不同，不能直接用来推算封面的提速倍数。

可在仓库根目录运行 `npm run test:ir`，将同一份 KLIB 分别交给常驻管线和独立缓存的原版 K2JS，逐轮核对应用入口 JS 与声明文件。对照模式会增加编译耗时。普通构建测速用 `npm run bench:hmr`，原版后端的对照用 `KJS_RESIDENT_IR=0 npm run bench:hmr`。这些命令使用临时副本，不计浏览器回执。

## 0.6.0 基线

### 页头连续修改

[原始数据](kvue-hmr.csv)包含同一会话中 44 次不同的源码改动。每次保存后等 Vue 完成 DOM 更新并向 Vite 回执，再修改下一次。监测起点是 Vite 的文件变更时间戳，终点是服务端收到 `nextTick` 回执。文件系统投递事件前的延迟和屏幕绘制不在统计内。`worker_ms` 统计工作线程处理时间，包含 KLIB 和链接阶段。每列独立计算中位数。

| 修改方式 | 样本数 | KLIB | JS 链接 | DOM 回执 | 回执最小至最大 |
| --- | ---: | ---: | ---: | ---: | ---: |
| KVUI 普通字符串 | 8 | 跳过 | 跳过 | 28.5 ms | 23–105 ms |
| `.uppercase()` 表达式内的输入 | 36 | 453 ms | 1,387 ms | 1,884 ms | 1,312–3,178 ms |

首次建立开发缓存用了 104.6 秒。初始场景为选中“在读”，搜索“海风”，在当前页输入 167，暂不保存。连续修改 `ShelfHeader.kt` 中的 `span`，先使用 `"阅读时间 · 1"` 至 `"阅读时间 · 8"`，再使用 `"Shelf live 1".uppercase()` 至 `"Shelf live 12".uppercase()`，最后使用 `"After warmup 1".uppercase()` 至 `"After warmup 24".uppercase()`。浏览器显示了最后的大写结果。44 条重载日志都指向 `shelf.ShelfHeader`，筛选、搜索、草稿和焦点保留。

### 同时更新六个封面

独立启动第二次开发服务，首轮缓存耗时 127.6 秒。显示全部六本书并编辑第一本的进度。将 `BookCover.kt` 的 `subtitle.split(" ").joinToString(" ") { capitalize(it) }` 修改为 `subtitle.uppercase()`，随后还原。这组改动改变了函数调用和 lambda 结构，两轮都只重编 `BookCover.kt`。六个封面均如预期变化，输入焦点和未提交的 167 页保留。

| 修改 | KLIB | JS 链接 | 工作线程 | DOM 回执 |
| --- | ---: | ---: | ---: | ---: |
| 修改封面逻辑 | 524 ms | 7,120 ms | 7,687 ms | 7,993 ms |
| 恢复原逻辑 | 863 ms | 4,944 ms | 5,837 ms | 6,028 ms |

### 当时的独立复测

在仓库根目录运行 `npm run bench:hmr -- 6`，它会在临时副本中分别执行 6 次文案更新和 6 次 Kotlin 表达式修改，检查错误恢复，随后清理副本。该命令只测从写文件到构建工作线程返回，含线程通信，不会启动浏览器。在其他测试同时运行时，这两组的中位数分别为 8 ms 和 3,731 ms。机器负载、JVM 预热、修改内容及两次保存的间隔都会影响耗时。
