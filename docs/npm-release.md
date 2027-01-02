# kjs 的 npm 发布

一次发版包含三个 npm 包、GitHub Release 上的 IDEA 和 WebStorm 插件 ZIP，以及 [Maven Central 注解库](maven-release.md)。应用只把 `@evil-kt/kjs` 加入依赖，编译器根据 `kotlin.json` 选择另外两个包。

| npm 包 | 0.0.9 版本 | 内容 |
| --- | --- | --- |
| `@evil-kt/stdlib` | `0.0.9-2.5.0` | kjs 标准库 KLIB、共享 ESM、按文件适配器、类型声明和链接布局 |
| `@evil-kt/coroutines` | `0.0.9-1.10.2` | kotlinx.coroutines、atomicfu、DOM 兼容库和 kjs 适配层的四个 JS KLIB |
| `@evil-kt/kjs` | `0.0.9` | CLI、Vite 插件、编辑器支持和两个运行时包的版本及校验清单 |

[制包脚本](../scripts/runtime-release.mjs)按 `kjs 版本-上游版本` 生成实际的 npm 版本。库版本在 SemVer 中属于预发布版本，发布时显式指定 `--tag latest`。CLI 使用精确版本，不依赖标签和范围解析。每个库的 tarball SHA-512 和文件 SHA-256 都写入 CLI 的 `lib/runtime.lock.json`。发布后如需更换任一库的内容，需要重新确定版本并生成对应的 CLI。

## 0.0.9 虚拟源码与 WebStorm 预览版

- 绑定插件可分别提供 [`virtualKotlin` 构建输入](binding-plugins.md#虚拟-kotlin-源文件) 和 [`embeddedKotlin` 编辑区间](embedded-kotlin.md)。CLI 和 Vite 支持直接从宿主文档编译，不再要求适配器在源码目录写入临时文件。
- [IDEA](../idea/README.md) 与 [WebStorm](../experiments/webstorm/README.md) 使用各自的 ZIP。安装新 ID 前先卸载旧 ID 的插件。IDEA 的最低兼容版本仍为 0.0.8，嵌入文档编辑需要 0.0.9。Vue SFC 还需要提供上述接口的 KVUE 适配器。
- 改进 Windows 编译和类型查询、KLIB 编译进程复用及增量预热。Maven 注解库与 CLI 同步升级到 0.0.9。

## 0.0.8 工具链与编辑器

- 从[锁定的 KMR 源码](kmr.md#从源码构建-kmr)构建 CLI 和 IDEA 插件。准备正式构件前清除本地联调变量 `KMR_HOME`，确保两者使用相同的源码摘要。Java 21 可通过项目配置、`JAVA_HOME` 或 `PATH` 发现。
- 需要 0.0.8 或更高的兼容 IDEA 插件。[Book 示例](../examples/idea-references)覆盖跨语言属性重命名、Vue 作用域插槽和[未保存声明的首查与恢复](live-typescript.md#首次打开与-ts-服务重启)。
- 增量编译覆盖[星号导入和主构造器](abi-invalidation.md#星号导入和主构造器)、[KSP 生成文件](source-tree.md#ksp-生成文件归属)和[共享 TS 函数的热更新](member-hmr.md#经过重导出的-ts-函数)。[KLIB 双向消费](kmp-compatibility.md)记录了默认插件对运行时的要求。
- [Maven 注解库](maven-release.md)与 CLI 使用同一版本。检查 npm 三包、插件和注解构件后，再从 master 发起正式发布。

## 0.0.7 组件互操作

- [绑定插件](binding-plugins.md)可提供 FIR 作用域、嵌套类型和带泛型的链式调用。必填输入可由显式值、可写绑定或约定的内容块提供。
- 通过 `projectExports` 为真实 JS 值声明公开名称和泛型类型。按文件导入和包入口共享同一实例。
- IDEA 最低兼容版本升至 0.0.7，支持未保存的组件输入与公开值更新。旧插件需要从 [GitHub Releases](https://github.com/evil-kt/kjs/releases) 升级。
- 可通过 `npm run test:bindings` 和 `npm run test:idea:bindings` 检查通用投影，通过 [KVUE 四向往返示例](https://github.com/IceCream-QAQ/KVUE/tree/master/kjs/demo/exports) 验证实际组件。

## 0.0.6 双栈候选验收

[验证工作流](https://github.com/evil-kt/kjs/actions/runs/52104216069)在 `b27791b` 上以 `publish=false` 运行。三个构件任务均成功，npm 上传、GitHub Release、Central 提交与轮询均跳过。随后在 [0.0.6 发布运行](https://github.com/evil-kt/kjs/actions/runs/52118327982)中完成正式交付。

| 入口 | 本轮结果 |
| --- | --- |
| `npm run test:interop` | 44 项通过。包含普通 KMP KLIB、kjs 再导出、原生引用读写、类型声明及 Vue 组件绑定 |
| `npm run test:vue` | 136 个代表调用无新增 TS 回退，125 个离线通过，73 个反例均被拒绝 |
| `npm run test:coroutines` | 24 项通过。覆盖组件事件、watch、Promise、拒绝处理及 JS 实参数量 |
| `npm run test:idea:jso` 与 `npm run test:idea:live` | 隔离 IDEA 工程通过 Kotlin 诊断、真实 TS 补全、未保存导航、深浅代理、只读和撤销验证。需要 0.0.6 或更高版本的插件 |
| [KVUE 独立消费者](../TODO.md#当前双栈验证) | 同批 Maven 与 npm 构件，比较 KSP 输出和运行结果。KMP 保留包装，kjs 保留 Vue 原生引用。用 Vite 验证组件热更新与失败恢复 |

发布新版本后，在新目录验证对应的 CLI、Maven 注解和 JS 变体，移除本地仓库覆盖。KVUE 侧的最终交付见 [KVUE #11](https://github.com/IceCream-QAQ/KVUE/issues/11)。

## 本地准备

在仓库根目录执行以下命令。首次制包需要准备 JRE、编译器、Kotlin 源码和协程上游 KLIB。源码仓库用锁定输入引导构建。发布的 CLI 从 npm 取得预编译的运行时库。

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run release:check
```

| 命令 | 作用 |
| --- | --- |
| `npm run pack:npm` | 先生成两个库及校验清单，再生成 CLI。三个 tarball 和三个 SHA-256 文件放在 `release/npm/` |
| `npm run pack:stdlib` 或 `npm run pack:coroutines` | 单独构建一个库用于检查。发布前应完整执行 `release:check` |
| `npm run test:npm` | 重新制包，在独立项目安装 CLI，用本地镜像验证按需下载、离线编译、跨模块 Pair、协程、TypeScript 和 Vite，对三包执行发布预演 |
| `npm run release:check` | 先运行单元测试，再执行 `test:npm` |
| `node scripts/npm-release.mjs verify` | 重新验证现有三个构件 |

本机制包会同时预热本机 `KJS_CACHE`。在另一个没有缓存的环境中试装未发布的 CLI，需要让该环境能通过镜像取得同一组库。验证脚本会启动仅监听本机的临时 registry，无需先公开发布。

```sh
cd release/npm
shasum -a 256 -c *.sha256
```

## 项目如何取包

在 `kotlin.json` 中选择 Kotlin 2.5.0 的 `kotlin`、`browser`、`node` 或 `bun` 平台即可启用对应的标准库。ES5 和 Kotlin 2.4.21 继续使用原有的上游兼容路径。`coroutines: true` 启用结构化并发。详见[标准库](shared-stdlib.md)和[协程](coroutines.md#可选的结构化并发)。

[包管理器适配层](../src/runtime-packages.ts)依次检查 `KJS_PACKAGE_MANAGER`、最近的 `package.json#packageManager`、项目或工作区的锁文件和管理器标志、调用方环境。无提示时默认使用 npm。多个锁文件同时存在且无法由调用方消除歧义时，显式指定管理器。`kjs env` 显示实际选择和运行时版本。读取配置不会发起下载。

| 管理器 | 获取方式 | 镜像配置 |
| --- | --- | --- |
| npm | 从项目执行 [`npm pack`](https://docs.npmjs.com/cli/v11/commands/npm-pack/)，指定精确版本和临时输出目录 | [`.npmrc`](https://docs.npmjs.com/cli/v11/configuring-npm/npmrc/)、scope、环境变量 |
| pnpm | 独立临时工程中执行 `pnpm install` | `.npmrc`、`pnpm-workspace.yaml` 及管理器自身配置 |
| Yarn 1 / 4 | 独立临时工程中使用 Classic 或现代 Yarn 的 `install`，临时工程采用 `node-modules` | `.yarnrc`、`.npmrc` 或 [`.yarnrc.yml`](https://yarnpkg.com/configuration/yarnrc) 的 `npmScopes` |
| Bun | 独立临时工程中执行 `bun install --no-save` | `bunfig.toml`、`.npmrc` |
| Deno 2 | 独立临时工程中执行 [`deno install --node-modules-dir=auto --no-lock`](https://docs.deno.com/runtime/reference/cli/install/) | [`.npmrc`](https://docs.deno.com/runtime/fundamentals/node/) |

临时工程只声明一个精确版本的运行时包，禁用依赖的生命周期脚本。kjs 让管理器处理认证，不解析、复制或打印令牌。临时目录使用配置文件链接，取包后删除。CLI 只缓存通过文件校验的内容，不修改应用清单或锁文件。失败时检查当前管理器的安装、镜像同步和认证，kjs 不会改用其他管理器重试。

`kjs setup`、编译、Vite 和 IDEA 导入共用缓存。`kjs setup --offline` 只接受已校验的 kjs 缓存。`KJS_CACHE` 默认是 `~/.cache/kjs/v1`。取得标准库后，kjs 将项目的 `node_modules/@evil-kt/stdlib` 链接到已校验的包目录（Windows 使用目录联接）。共享输出直接从 `@evil-kt/stdlib` 导入。协程 KLIB 只在编译时链接。当前 CLI 仍要求 Node.js 和可写的常规 `node_modules` 布局，Yarn 项目请选择 `nodeLinker: node-modules`。Bun 和 Deno 在这里负责取包。

kjs 记录自己创建的链接和文件身份，并在包管理器清理链接后自动补建。升级 kjs 或更改 `KJS_CACHE` 时，只更新自己管理的链接。已有同名目录和其他工具创建的链接会保留，发生冲突时共享构建会报错。要显式使用项目自行安装的运行时，见[标准库说明](shared-stdlib.md)。

在已安装相应管理器的机器上可运行以下测试。它会为每个管理器使用空的运行时缓存和要求认证的本地镜像，检查应用文件、离线行为及损坏缓存。

```sh
KJS_TEST_PACKAGE_MANAGERS=npm,pnpm,yarn,bun,deno npm run test:registry
```

## GitHub Actions

在默认分支合入[工作流](../.github/workflows/npm-release.yml)后，从 **Actions → kjs release → Run workflow** 手动启动。普通 push 和 Git 标签不会触发发布。

工作流并行构建 npm 包、IDEA 插件和注解库。npm 任务从固定的 JetBrains/kotlin 提交检出 Maven 源码归档缺少的源集。按 `compiler/stdlib/sources.json` 逐个校验并缓存，避免在 CI 逐文件请求原始源码。升级 Kotlin 时需同时更新锁文件和工作流的源码提交。插件任务下载固定的 Linux x64 IntelliJ IDEA 2026.3（263.7307.200），按固定的 SHA-256 和构建号校验，使用自带的 JBR 与 Kotlin 编译器运行 `npm run build:idea`。随后 `node scripts/idea-release.mjs` 核对插件 ID、版本、JavaScript 支持、入口类与 ZIP 结构，排除测试入口及 Kotlin 覆盖类。

[WebStorm 预览版](../experiments/webstorm/README.md)在 npm 包验证通过后使用同一批 CLI 和标准库。Linux 构建使用 WebStorm 2026.3（263.7307.202）、JDK 25 和 Gradle 9.7.1，从仓库内的 Kotlin 适配源码生成前端。GitHub 发行包使用 `com.evil-kt.kjs.webstorm`，Plugin Verifier 仅排除产品名检查 `TemplateWordInPluginId`。平台冒烟测试和兼容性检查通过后，`scripts/webstorm-release.mjs` 校验完整 ID、版本、运行时、插件入口、Node 脚本和许可，生成 ZIP 与 SHA-256。

1. 默认关闭 `publish`，运行四个验证任务。可从同一次运行下载 `npm-release-<版本>`、`idea-plugin-<版本>`、`webstorm-plugin-<版本>` 和 `kjs-annotations-<版本>`。不会上传到 npm、Central 或 GitHub Release。
2. 三个 npm 包均使用 [Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)，组织 `evil-kt`、仓库 `kjs`、文件 `npm-release.yml`、环境 `npm-release`。另需配置 [Maven 签名与 Portal 授权](maven-release.md#首次配置)。
3. 正式发布时选择 `master`，勾选 `publish`，输入根 `package.json` 的完整新版本。四个验证任务成功后，`publish` 校验版本一致、`master` 提交、标签和构件摘要，按标准库、协程、CLI 的顺序上传到 npm。
4. `release` 重新核对两个插件的 ZIP 和校验文件，在相同提交上创建 GitHub Release，上传同版 IDEA、WebStorm 插件及各自的 SHA-256。发布说明包含安装提示、桥接协议、最低插件版本和 Maven 坐标。
5. `central` 等待 npm 和 GitHub Release 均成功，校验标签指向与本次运行相同的提交，核对同次构建的 Maven 目录摘要，签名并自动提交。`central-status` 根据部署编号等待 `PUBLISHED`。仅前四步完成时，注解包可能仍在同步。

只有 `publish` 持有 GitHub OIDC 发布权限，只有 `release` 持有 `contents: write`。Central 两项任务使用 `maven-central` 环境，只有提交步骤使用签名私钥。

### 中断后继续

- Maven 失败时先看[部署状态和恢复步骤](maven-release.md#中断后继续)。在原运行选择 **Re-run failed jobs** 可保留已成功的 npm 和 Release 任务。
- 若 GitHub Release 失败，先核对同名标签、草稿和已有附件。确认无冲突后重跑原运行的失败任务。已有草稿时用同次运行的 ZIP 补齐缺失附件。
- 若 npm 仅部分发布，先逐包核对 `dist.integrity`，不可覆盖已占用版本。避免重跑整个发布流程。

发布后检查 GitHub 标签提交与 Actions 的提交一致。从提供两款插件的 Release 下载四个附件，在仓库根目录设置版本后，切换到下载目录执行校验。

```sh
version=$(node -p "require('./package.json').version")
cd ~/Downloads
shasum -a 256 -c "kjs-idea-$version.zip.sha256" "kjs-webstorm-$version.zip.sha256"
```

发布后，在三个包的 npm 版本页核对来源仓库、工作流、提交和运行记录。可在临时项目安装三个精确版本后执行 `npm audit signatures`，并将从 npm 取回的归档与该次运行的 SHA-256 清单逐一比较。

从 0.0.6 起注解直接读取根版本。根版本更新时同步修改 `package.json`、`package-lock.json` 和 IDEA 插件描述符。制包时会检查三者一致。`packages/` 下的私有模板和旧版测试归档只用于开发，正式发布使用 `release/npm/` 的三份已校验文件。
