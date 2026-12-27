# 发布 kjs 注解到 Maven Central

[注解包](../packages/annotations/README.md)和 npm CLI 共用 [Annotations.kt](../tool/annotations/Annotations.kt)。只有 `@JsSignature` 和 `@JsIgnore` 进入独立注解库。版本在 [packages/annotations/package.json](../packages/annotations/package.json) 管理，与 npm 及 IDEA 版本独立。

| 用途 | 标识 |
| --- | --- |
| KMP 的 `jsMain` 依赖 | `com.evil-kt.kjs:kjs-annotations:0.0.1` |
| Kotlin/JS 变体 | `com.evil-kt.kjs:kjs-annotations-js:0.0.1` |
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
3. 在 GitHub 创建 `maven-central` 环境，限制部署分支为 `master`。将下表四项配置为环境 Secrets。本地操作时可以通过密钥管理工具为发布命令注入同名环境变量。

| 变量 | 内容 |
| --- | --- |
| `SIGNING_KEY` | ASCII armor 格式的单个 GPG 私钥，保留换行 |
| `SIGNING_PASSWORD` | 私钥口令 |
| `MAVEN_CENTRAL_USERNAME` | Portal Token 的用户名 |
| `MAVEN_CENTRAL_PASSWORD` | Portal Token 的密码 |

## 运行发布

手动运行 [Maven annotations](../.github/workflows/maven-release.yml)。默认 `verify` 只验证并保存未签名仓库。暂存或发布时选择 `master`，输入注解包版本。环境审批后会校验分支提交和同次构建摘要，在临时密钥环中签名，再从 ZIP 逐项验签。

| 工作流模式 | 本地命令 | 行为 |
| --- | --- | --- |
| `verify` | `npm run test:maven` | 使用临时测试密钥 |
| 仅本地签名 | `npm run sign:maven -- 0.0.1` | 只需签名凭据，生成 `release/maven/kjs-annotations-0.0.1.zip` 和校验文件 |
| `stage` | `npm run stage:maven -- 0.0.1` | 签名并上传，等待 `VALIDATED`，到 Portal 核对并确认发布 |
| `publish` | `npm run publish:maven -- 0.0.1` | 签名并新建自动发布任务，等待 `PUBLISHED` |

本地签名和上传读取已生成的仓库，执行前先运行 `npm run test:maven`。选用一种上传模式即可。**已经暂存的版本在 Portal 中确认，避免再用 publish 重复上传。** 首次发布建议用 `stage`。发布到 Central 的版本无法覆盖。

[Central API](https://central.sonatype.org/publish/publish-portal-api/) 返回部署 ID 后，脚本会打印 `npm run status:maven -- <部署ID>`，可以用 Token 单独查询。遇到超时或连接中断先核对 Portal 记录。客户端不会自动重传 ZIP。
