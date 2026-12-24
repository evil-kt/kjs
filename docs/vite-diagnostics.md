# Kotlin 编译错误与 Vite 原生浮层

从 kjs 0.22.0-overlay.1 起，开发服务器可以在第一次 Kotlin 编译失败后继续运行。浏览器显示 Vite 自带的错误浮层。它使用编译器给出的文件、行列、错误范围和消息，可以点击文件链接跳转，也可以按 Esc 或点击浮层外部关闭。

## 用书架复现

在安装好依赖的仓库里执行以下命令，或使用已经打包的模板。

```sh
npm run pack:shelf:imports
tar -xzf release/kvue-vite-imports-starter.tar.gz
cd kvue-vite-imports
npm ci
npx kjs idea
```

用配套的 IDEA 2026.3 打开这个目录，确认项目可信后等待同步。修改 [HeaderTitle.kt](../examples/kvue-vite/direct/src/HeaderTitle.kt)，保存以下代码。

```kt
package shelf

internal fun headerTitle() = formatLabel(noSuchTitle())
```

在同一目录的另一个终端运行 `npm run dev`。打开 Vite 给出的地址，浮层会高亮 `noSuchTitle`，显示 `Unresolved reference 'noSuchTitle'.` 和 `HeaderTitle.kt:3:42`。点击文件位置，IDEA 应当在当前工程的 Kotlin 文件中把光标移到 `noSuchTitle` 的首字母。将参数改回 `"私人阅读空间"` 并保存，浏览器自动加载书架。首次构建时尚未挂载应用，此处会进行一次整页加载。

接下来选择「在读」，搜索「海风」，打开「记录进度」并输入 197。保留草稿并重复以下操作。

1. 再次使用 `noSuchTitle()` 并保存，浮层下方仍是上一次编译成功的书架。
2. 改为 `"修复后的书架"` 并保存。浮层消失，Vite 只更新页头，搜索词、筛选和页码草稿保持原样。
3. 再次制造错误，直接撤销并保存至上一步的内容。此时 JS 完全相同，浮层仍会关闭，无需重新加载应用。

## 工作方式

- [Kotlin 增量编译器](../compiler/dev/Incremental.kt) 从 `MessageCollector` 读取首个带位置的错误，随完整终端诊断传给 Node。工作线程保留结构化位置。[诊断转换](../tool/diagnostics.mjs) 生成 Vite 的 `message`、`id`、`loc` 和 `frame`，隐藏 Node 调用栈。只为工程内已知源文件读取片段。无法定位到源码时显示文字诊断。
- [Vite 插件](../tool/vite.mjs) 首次编译失败时仍监听输入文件。第一次成功前，开发页只加载 Vite 客户端和诊断监听程序。新标签页可以取得未解决的错误。生产构建和 `kjs check` 继续在编译失败时返回非零退出码。
- [浏览器监听程序](../tool/diagnostics-client.mjs) 在新的成功更新抵达前关闭 kjs 的浮层，防止 Vite 的首次更新逻辑刷新整个页面。撤销到已发布版本时也会收到恢复事件。该程序不创建独立的错误 UI。设置 `server.hmr.overlay: false` 后遵循 Vite 配置。
- 语法错误有时会让 Kotlin 判断声明发生变化。[开发编译会话](../tool/incremental.mjs) 在这种情况下暂时保留旧会话，等替代编译成功后再释放。实际改变函数签名、组件契约、文件结构或共享依赖，仍可能触发重建和整页刷新。被 Vue 重挂载的组件自身状态可能重置。
- [本机跳转](../tool/idea-navigation.mjs) 沿用 Vite 的 `__open-in-editor` 链接。配套插件启动的 Node 子进程通过工程专用的 Unix 套接字接收位置。只转交当前错误中已知的 Kotlin 位置，[IDEA](../idea/src/ProjectSync.kt) 再核对项目受信任且文件已导入，并将行列转换为编辑器偏移。没有可用的 kjs IDEA 实例时，回到 Vite 默认编辑器选择。若系统已安装 JetBrains 的 `idea` 命令，可用 `LAUNCH_EDITOR=idea npm run dev` 指定普通 IDEA。

## 验证

```sh
npm test
npm run test:overlay
npm run test:idea:overlay
npm run test:idea:overlay -- --browser
```

[开发服务器测试](../integration/overlay.test.mjs) 使用临时 KVUE 工程和真实的 Vite WebSocket，覆盖启动错误、迟加入的浏览器、修复、精确撤销、声明语法错误、TS 参数诊断和生产构建失败。[IDEA 测试](../scripts/idea-overlay.mjs) 默认请求同一文件链接，带 `--browser` 时等待手动点击。测试在隔离的无界面 IDEA 中核对当前编辑器和实际光标偏移。测试启动器只进入测试插件。

在 macOS arm64、Vite 8.4.4、Kotlin 2.5.0、TypeScript 6.0.3 和 IntelliJ IDEA 2026.3 上，浏览器实际点击文件位置后，IDEA 返回了 `HeaderTitle.kt:3:42`。无界面测试不验证操作系统是否把 IDEA 窗口切到前台。
