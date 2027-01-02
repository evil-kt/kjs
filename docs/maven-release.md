# 发布 kjs 注解到 Maven Central

[注解包](../packages/annotations/README.md)和 npm CLI 共用 [Annotations.kt](../tool/annotations/Annotations.kt)。独立注解库包含 `@JsSignature`、`@JsIgnore`、`@JsType` 和 `@KjsInline`。从 0.0.6 起，版本由[根清单](../package.json)统一提供。CLI 0.0.5 对应已发布的注解 0.0.1，保留这个历史组合，不补发中间版本。

| 用途 | 标识 |
| --- | --- |
| KMP 的 `jsMain` 依赖 | `com.evil-kt.kjs:kjs-annotations:0.0.9` |
| Kotlin/JS 变体 | `com.evil-kt.kjs:kjs-annotations-js:0.0.9` |
| KLIB 模块名 | `dev.kjs:kjs-annotations`，供已有 kjs 识别和去重 |
| Kotlin 包名 | `dev.kjs` |

## 本地构建与验证

使用 Node.js 22.14+、JDK 21。验签和发布还需要 PATH 中的 `gpg` 和 `gpgconf`。构建和发布过程不调用 Gradle 或 Maven CLI。

```sh
npm ci --ignore-scripts
npm run test:maven
```

- 只制包时运行 `npm run pack:maven`。Node 调用原版 Kotlin/JS 编译器，使用[单独锁定的编译器与标准库](../packages/annotations/compiler.lock.json)，让使用 Kotlin 2.3.21 的库也能消费。首次运行需要下载锁定的依赖。缓存齐全时可设置 `KJS_OFFLINE=1`。
- 生成目录 `release/maven/repository/` 每次重建。根模块用 Gradle Module Metadata 指向 JS 变体。两个模块都包含 POM、源码、文档及校验文件。`release/maven/repository.sha256` 绑定相对路径与文件摘要。
- `test:maven` 包含制包、KLIB 消费、元数据、篡改、临时密钥签名和模拟 Central 请求测试。测试不读取发布凭据、不上传。用真实 KMP 消费端验证时，将 `KJS_ANNOTATIONS_REPO` 指向生成的目录，按[接入示例](../packages/annotations/README.md)添加依赖。
- 需要复验 kjs 投影时，另将 `KJS_ANNOTATIONS_KLIB` 指向生成目录内的 JS `.klib`，执行 `node --test integration/annotations.test.mjs`。这项测试还需要 kjs 应用工具链。

## 首次配置

1. 在 [Central Portal](https://central.sonatype.com/) 确认账号拥有 `com.evil-kt.kjs` 的发布权限。验证父命名空间 `com.evil-kt` 时，在 `evil-kt.com` 配置 [DNS TXT 验证记录](https://central.sonatype.org/register/namespace/)。
2. 将签名公钥发布到 [Central 支持的公钥服务器](https://central.sonatype.org/publish/requirements/gpg/)，并[生成 Portal User Token](https://central.sonatype.org/publish/generate-portal-token/)。
3. 在 GitHub 创建 `maven-central` 环境，限制部署分支为 `master`。下表四项可使用授权给本仓库的组织 Secrets 或环境 Secrets。组织级凭据的访问范围由组织策略控制。本地操作时可以通过密钥管理工具为发布命令注入同名环境变量。

| 变量 | 内容 |
| --- | --- |
| `SIGNING_KEY` | ASCII armor 格式的单个 GPG 私钥，保留换行 |
| `SIGNING_PASSWORD` | 私钥口令 |
| `MAVEN_CENTRAL_USERNAME` | Portal Token 的用户名 |
| `MAVEN_CENTRAL_PASSWORD` | Portal Token 的密码 |

## 运行发布

手动运行 [kjs release](../.github/workflows/npm-release.yml)。默认只做验证，包含临时密钥签名和模拟上传。正式发布只需输入一次新的 kjs 版本并勾选 `publish`，详见[统一发版流程](npm-release.md#github-actions)。

当三个 npm 包和带 IDEA、WebStorm 插件的 GitHub Release 均已发布后，`central` 校验标签提交和 Maven 构件摘要，用正式密钥签名并上传至 [Central API](https://central.sonatype.org/publish/publish-portal-api/)。工作流使用自动发布模式。`central-status` 用回传的部署 ID 查询，收到 `PUBLISHED` 才成功。

## 中断后继续

- 若 `central-status` 查询超时，在原工作流选择 **Re-run failed jobs**。状态查询复用已接收的部署 ID，不会重复提交 ZIP。也可以使用 `npm run status:maven -- <部署ID>` 单独查询。
- 若 `central` 提交时断线，先到 Portal 核对是否已接收。确认尚未接收且原故障已排除，才重跑原运行的失败任务。已接收的部署按其 ID 跟踪，避免重传。
- 若 Central 明确返回 `FAILED`，先查看校验错误。需要修改同版已公开的 npm 内容时，应准备新的 kjs 版本。不要覆盖已发布的构件。

## 本地维护命令

手动排障或维护已有部署时，可以使用以下命令。上传前先运行 `npm run test:maven`，并核对版本和上传记录。

| 本地命令 | 行为 |
| --- | --- |
| `npm run sign:maven -- <版本>` | 只需签名凭据，在 `release/maven/` 生成 ZIP 和校验文件 |
| `npm run stage:maven -- <版本>` | 签名并暂存，等待 `VALIDATED`，在 Portal 核对并确认发布 |
| `npm run publish:maven -- <版本>` | 签名并新建自动发布任务，等待 `PUBLISHED` |

本地上传会直接提交到 Central。已暂存的版本在 Portal 中确认，不要再用自动发布命令或发版工作流重复上传。
