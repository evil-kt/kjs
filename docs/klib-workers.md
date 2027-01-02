# 纯 Kotlin 模块与开发服务

这些源码入口供需要控制完整编译图的宿主使用，未加入 npm 的公共导出。单环境项目仍可直接用 `kjs compile` 和 Vite 插件。

## 生产编译

从 `tool/klib-graph.mjs` 调用 `buildKlibs`。宿主提供独占缓存目录、源文件的绝对路径、公共源集子集和模块依赖。只处理选定入口及其传递依赖。

```js
const states = await buildKlibs({
  root, targets: ["app"], workers: 2, processors: 4,
  modules: [
    { name: "model", files: [common, platform], common: [common] },
    { name: "app", files: [main], dependsOn: ["model"] },
  ],
})
```

可通过 `java` 指定 Java 安装位置，也可以用 `runtime` 选择运行时，默认沿用自动发现。限定 Kotlin 2.5.0、ES2015、ES 模块、Kotlin 与 DOM 库。带 TypeScript 投影、自定义插件、额外依赖和友元的模块继续用完整环境编译。每个进程一次只编一个模块，每次创建新的编译器。设置 `workers: 1` 可关闭并行。调度器等待每条传递依赖完成，再启动对应任务。宿主需串行访问同一缓存目录。

产物位于 `modules/<name>/current/<name>.klib`。调度前会检查各模块的输出目录。如果文件系统把 `Core` 和 `core` 解析到同一目录，构建会报错并保留原产物。

输入指纹涵盖源文件、工具链和传递依赖的编译接口。KLIB 元数据、内联数据、默认值、常量、契约、推断返回值以及声明变更都参与失效判断。命中时还要核对产物完整摘要。编译接口摘要只用于判断下游能否复用，最终 JS 链接和友元编译必须使用完整 KLIB 内容。传入 `force: true` 可跳过模块缓存读取。

## 本地开发

`tool/compile-service.mjs` 提供本地串行编译队列。服务键必须覆盖工作树、编译器配置、锁文件和宿主实现。服务端决定源文件范围、工作目录和编译命令，客户端只发起同步或停止请求。最后一个客户端断开十分钟后关闭服务并清理编译会话。

`tool/live-modules.mjs` 将首次编译的逐文件 ESM 保存在内存。拿到 `developmentSession` 的构建结果后，用 `modules.apply({ ...result.stats, entry: result.js })` 更新。编译器的 `outputs` 包含本轮所有输出，`emitted` 只标识第一个文件。有删除或完整发布时重新同步。宿主错过中间版本时应传入 `resync: true`。

宿主用源集内容摘要校验快照，必须在编译成功后才替换快照。快照仅用于恢复开发页面，不能用于生产链接。

```sh
npm run build:cli
node --test test/klib-graph.test.mjs test/compile-service.test.mjs integration/startup-cache.test.mjs
```

## 首次加载与无改动检查

在采用逐文件输出、常驻 FIR 和 IR 的宿主上，给编译器 JVM 设置 `-Dkjs.lazySourceAbi=true` 可保留查找记录并按需解析声明。修改文件的旧契约取自上一次成功编译的内存快照。需要跨文件查找调用方时补齐索引。首次改动的耗时应与初始化分开记录。

多平台编译中，如果同一轮需要重新检查公共和 JS 两个源集，或无法判断新增文件的归属，编译器会回退到完整前端检查。这样公共源码仍可使用可选 JVM 注解，也不会意外访问 JS 专有声明。

对没有模块依赖、额外软件包、协程和代码生成器的小型宿主，可选用 `kotlinJs({ startupCache: true })`。最多八个 Kotlin 文件。首次生成开发产物后会在本地缓存目录记录完整摘要。重新启动时仍校验配置、源文件、TypeScript 声明和输出文件集。匹配后交给 Vite 使用，串行队列在后台初始化增量编译器。有编辑到达时会等预热结束再处理。预热失败后下次编辑重新编译。这个选项默认关闭。

开启启动缓存后，每次增量发布前都会校验上一轮的整组产物。如果有文件缺失或内容不匹配，宿主会从编译器私有目录重新发布完整输出，之后再更新缓存记录。

`tool/build-record.mjs` 中的 `buildRecord(path, inputs, outputs)` 接收一个返回输入摘要的函数和一个列出全部预期输出路径的函数。调用者负责列入所有配置、工具链、中间库和最终产物，并在编译和验证全部成功后才调用 `publish()`。缺件、内容改变或输入在编译期间改变都不能生成可命中的错误记录。
