# 0.0.1 候选包验收记录

以下验收使用同一次 `npm run release:check` 生成的三个本地压缩包。源码基线为 [#37](https://github.com/evil-kt/kjs/pull/37)，环境为 macOS arm64、Node.js 24.24.0、npm 11.21.3、TypeScript 6.0.3、Vite 8.4.4 和 Kotlin 2.5.0。构件保存在 `release/npm`，未发布到公共仓库。

| npm 构件 | SHA-256 |
| --- | --- |
| `@evil-kt/kjs@0.0.1` | `6a90f1d9a69a49485f84ce8a7452567cd69afebdf89421723496366fcf550acf` |
| `@evil-kt/stdlib@0.0.1-2.5.0` | `b39b7939fb87cf233b02236d579d203b1974fa469863a0994f0b7cd09b8fcc80` |
| `@evil-kt/coroutines@0.0.1-1.10.2` | `ce1738436c4d1d90467c38580c248850d976f99de81547f7476e9bd7883dd52f` |

复验前运行 `npm run release:check` 并保存本轮 `.sha256` 文件。用 `cd release/npm && shasum -a 256 -c *.sha256` 校验构件。消费工程使用系统临时目录，清空 `NODE_PATH`，从压缩包安装 CLI。常规用例复用已校验的工具链缓存。故障用例在专用缓存中操作。首次构建、认证镜像和离线验证的边界见各项说明。

## PRE-01 空工程

运行 `node --test integration/preview/empty.test.mjs`。两个空工程分别启用安装钩子和手动执行 `kjs init`、`kjs setup`，结果一致，重复初始化保留原值。仅声明 CLI，直接从包内 README 提取 `Book.kt`，`kjs check` 与 `kjs compile` 通过，Node 输出“海风来信”。加入 TS 与 JS 调用方后无需 tsconfig。错误属性在 `main.ts` 第 2 行报告 TS2339，恢复后再次通过，检查未创建或改写正式输出。

## PRE-02 Vite、Vue 与 TypeScript

```sh
KJS_TEST_CLI_ARCHIVE="$PWD/release/npm/evil-kt-kjs-0.0.1.tgz" node --test integration/preview/vite.test.mjs integration/vite-config.test.mjs
```

独立安装 Vue 3.5.44 与 Vite Vue 插件，保留 `@/*` 别名和 `vite/client`，合并声明映射。单配置和带项目引用的工程均从空 Kotlin 缓存开始，分别执行 `kjs types`、`tsc --noEmit` 或 `tsc -b`，然后用 `vite build` 和 `kjs vite build` 各构建一次。每次仅注册一个插件。Node 加载生产包得到 `[true,true,"Vue1",2,3]`，验证重导出的 Vue 响应式状态、双向调用、直接与虚拟入口的类身份。

开发服务还检查了本地 TS 更新、间接 TS 配置依赖、Kotlin 配置辅助函数、配置编译错误与修复，以及普通应用修改对编译会话的复用。

## PRE-03 KVUE 书架

使用 Chrome 159.0.8154.113 的隔离无头实例、Playwright Core 1.56.1 和 IDEA 2026.3。将 `KJS_PLAYWRIGHT` 指向驱动的 `index.mjs`，`IDEA_HOME` 指向 IDE 安装目录，运行以下命令。

```sh
export KJS_TEST_CLI_ARCHIVE="$PWD/release/npm/evil-kt-kjs-0.0.1.tgz"
node benchmarks/kvue-esm/measure.mjs
node benchmarks/kvue-esm/measure.mjs --direct
KJS_TEST_OVERLAY=1 node scripts/idea.mjs test --browser
node --test integration/overlay.test.mjs
```

两种入口各执行 45 次修改。每类预热 3 次，统计其余 12 次从写入到 Vue DOM 更新回执的中位数，单位为毫秒。生产 JS 体积以字节计。两种模式均只加载 1 份标准库。

| 入口 | 页头文案 | 页头逻辑 | 封面逻辑 | JS | gzip |
| --- | ---: | ---: | ---: | ---: | ---: |
| `virtual:kotlin` | 58.0 | 81.3 | 81.6 | 291380 | 75748 |
| 直接导入 `.kt` | 56.9 | 84.3 | 84.5 | 291345 | 75703 |

90 次均只改写目标组件模块。页面实例、在读筛选、海风搜索、草稿 197 和输入焦点保持。两种入口都通过错误后撤销与修改恢复。首次编译失败仍可访问 Vite，浏览器点击浮层后，真实 IDEA 编辑器选中 `HeaderTitle.kt` 第 3 行第 42 列。以上耗时和体积仅供对照。

## PRE-04 两个独立库与协程

```sh
export KJS_TEST_CLI_ARCHIVE="$PWD/release/npm/evil-kt-kjs-0.0.1.tgz"
node --test --test-concurrency=3 \
  --test-name-pattern='the same two npm|two independent npm|PRE-04|real npm workspace' \
  integration/preview/suspend.test.mjs integration/workspace.test.mjs \
  integration/klib.test.mjs integration/dts.test.mjs
```

以相同 CLI 独立构建 `records` 和 `lookup`。Kotlin 侧移出业务 JS 和 702 个声明文件，只用业务 KLIB 推断嵌套字段，运行输出 `Ada/4 KJS/7`。错误键、错误赋值和只读字段均有诊断。纯 TS 侧移除 KLIB 后编译运行通过，去掉预期错误注释后得到 12 条预期诊断。普通安装与提升安装均在 Node 和 Vite 验证共享 `Pair` 构造器。

候选包的协程用例验证 `Promise<void>`、JS 回调只收到两个业务实参、`await` 得到 `undefined`，以及 Kotlin 内部仍可判断结果为 `Unit`。

## PRE-05 包管理器与认证镜像

```sh
export KJS_TEST_CLI_ARCHIVE="$PWD/release/npm/evil-kt-kjs-0.0.1.tgz"
KJS_TEST_PACKAGE_MANAGERS=npm,pnpm,yarn,bun,deno node --test integration/registry.test.mjs
```

npm 11.21.3、pnpm 10.34.10、Yarn 4.19.0、Bun 1.3.6、Deno 2.9.10 五项通过。CLI 均由 Node 执行。每个管理器使用隔离的主目录、空运行时缓存和独立的本机认证镜像，复用编译器与 JRE。先按工程配置只获取标准库，再显式指定管理器并启用协程。精确版本和每个文件的 SHA-256 均与 CLI 内的锁一致。

五组都验证了离线恢复链接、损坏文件报错、离线零新增请求和清单、锁文件、镜像配置原样保留。npm 还覆盖了错误认证被拒与恢复，输出不包含测试令牌和镜像 URL。

## PRE-06 IDEA 原生工程

在已设置 `IDEA_HOME` 的环境执行 `node --test integration/preview/idea.test.mjs`。使用 IntelliJ IDEA 2026.3（263.7307.200）、自带的 Kotlin K2 与 TypeScript 服务。在仓库外安装候选包，逐文件对照插件、FIR 和开发编译器输入。运行候选 CLI 的 `kjs idea --prepare` 后，隔离的无头 IDEA 实例加载同一插件源码和测试入口，禁用 Gradle 插件。书架、引用示例与实时编辑分别从新的临时目录导入，不启动 Vite。

三组场景全部通过。关闭缺 Vue 的通知后未自动安装，手动恢复并同步后，`ref` 自动导入、参数信息和快速文档就绪。`Book.title` 在 Kotlin、JS、TS 和 Vue 间的跳转、重命名、撤销和重做通过，提交给 CLI 的重命名结果同样通过检查。同步编辑 Kotlin 和 TS 时，迟到的成功与错误响应均被丢弃。连续 20 次编辑、属性与函数增删、改类型、撤销和保存后的 CLI 诊断均符合预期。

## PRE-07 重装、离线与故障恢复

运行 `node --test integration/preview/recovery.test.mjs`。使用专用运行时缓存副本，复用已经准备好的编译器、内置库、JRE 和插件。禁用安装脚本后执行 `init`、`setup --offline` 和 `compile --offline`。重装与链接被清理后，分别通过 `setup` 和命中缓存的编译恢复链接。清单、锁文件、自定义平台和筛选配置保持不变。

运行时文件缺失或损坏时，离线命令退出并提示修复。恢复正确的缓存文件后可继续编译。分别移除 `Book.mjs`、`Book.export.mjs`、`Book.export.d.mts` 均能自动重建，并由 Node 验证入口返回 `ready`。平台配置损坏时上次产物仍可运行，恢复原文后缓存命中。用户自建包和软链接冲突均提前报错，原文件保留。
