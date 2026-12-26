# kjs 的 npm 发布

首版公开发布三个包。应用只把 `@evil-kt/kjs` 加入依赖，编译器根据 `kotlin.json` 选择另外两个包。

| npm 包 | 首版 | 内容 |
| --- | --- | --- |
| `@evil-kt/stdlib` | `0.0.1-2.5.0` | kjs 标准库 KLIB、共享 ESM、按文件适配器、类型声明和链接布局 |
| `@evil-kt/coroutines` | `0.0.1-1.10.2` | kotlinx.coroutines、atomicfu、DOM 兼容库和 kjs 适配层的四个 JS KLIB |
| `@evil-kt/kjs` | `0.0.1` | CLI、Vite 插件、IDEA 支持和两个运行时包的版本及校验清单 |

[制包脚本](../scripts/runtime-release.mjs)按 `kjs 版本-上游版本` 生成实际的 npm 版本。库版本在 SemVer 中属于预发布版本，发布时显式指定 `--tag latest`。CLI 使用精确版本，不依赖标签和范围解析。每个库的 tarball SHA-512 和文件 SHA-256 都写入 CLI 的 `lib/runtime.lock.json`。发布后如需更换任一库的内容，需要重新确定版本并生成对应的 CLI。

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

`kjs setup`、编译、Vite 和 IDEA 导入共用缓存。`kjs setup --offline` 只接受已校验的 kjs 缓存。`KJS_CACHE` 默认是 `~/.cache/kjs/v1`。取得标准库后，kjs 将项目的 `node_modules/@evil-kt/stdlib` 软链接到已校验的包目录。共享输出直接从 `@evil-kt/stdlib` 导入。协程 KLIB 只在编译时链接。当前 CLI 仍要求 Node.js 和可写的常规 `node_modules` 布局，Yarn 项目请选择 `nodeLinker: node-modules`。Bun 和 Deno 在这里负责取包。

kjs 记录自己创建的链接和文件身份，并在包管理器清理链接后自动补建。升级 kjs 或更改 `KJS_CACHE` 时，只更新自己管理的链接。已有同名目录和其他工具创建的链接会保留，发生冲突时共享构建会报错。要显式使用项目自行安装的运行时，见[标准库说明](shared-stdlib.md)。

在已安装相应管理器的机器上可运行以下测试。它会为每个管理器使用空的运行时缓存和要求认证的本地镜像，检查应用文件、离线行为及损坏缓存。

```sh
KJS_TEST_PACKAGE_MANAGERS=npm,pnpm,yarn,bun,deno npm run test:registry
```

## GitHub Actions

在默认分支合入[工作流](../.github/workflows/npm-release.yml)后，从 **Actions → npm release → Run workflow** 手动启动。普通 push 和 Git 标签不会触发发布。

1. 关闭 `publish` 时只构建、验证、上传 GitHub Actions 构件。下载 `npm-release-0.0.1` 可取得三份归档及其校验文件。
2. 在三个 npm 包上分别配置 [Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)。组织 `evil-kt`、仓库 `kjs`、文件 `npm-release.yml`、环境 `npm-release`。
3. 正式发布时选择 `master`，勾选 `publish`，输入与根 `package.json` 一致的完整版本号。发布任务核对三个归档及 CLI 锁定的两个 SHA-512，按标准库、协程、CLI 的顺序发布。

若首次发布尚无法设置受信任发布者，可以由有权限的账号在已验收的构件目录执行以下命令。**这些命令会公开发布，版本号不能重复上传。** 各发布步骤分别执行，若中途失败，请核对已发布版本的 `dist.integrity`，确认一致后仅发布余下的包。

```sh
npm publish ./evil-kt-stdlib-0.0.1-2.5.0.tgz --tag latest --access public --ignore-scripts --registry=https://registry.npmjs.org/
npm publish ./evil-kt-coroutines-0.0.1-1.10.2.tgz --tag latest --access public --ignore-scripts --registry=https://registry.npmjs.org/
npm publish ./evil-kt-kjs-0.0.1.tgz --tag latest --access public --ignore-scripts --registry=https://registry.npmjs.org/
```

根版本更新时同步修改 `package.json`、`package-lock.json` 和 IDEA 插件描述符。制包时会检查三者一致。`packages/` 下的私有模板和旧版测试归档只用于开发，正式发布使用 `release/npm/` 的三份已校验文件。
