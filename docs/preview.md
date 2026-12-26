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
