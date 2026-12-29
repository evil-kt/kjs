# KMR 符号接入实验

这个分支使用单运行时的 KMR 分析快照。kjs 从 Maven Local 取构件，仅在**开发、制包**时需要 KMR 工作树。使用生成的 npm 包和 IDEA 插件无需安装 Gradle、Maven 或 KMR 插件。

## 本地复验

KMR 使用 `experiment/kjs-0.0.8` 工作树，kjs 使用 `experiment/kmr-0.0.8`。以下命令假定两个目录相邻。准备 JDK 21、Node.js 24 和 IntelliJ IDEA 2026.3。

```sh
# 在 kjs 目录
(cd ../kmr-kjs && ./gradlew build publishToMavenLocal)
npm ci --ignore-scripts
npm run build:cli
node --test test/idea-references.test.mjs integration/kmr-projections.test.mjs
npm run test:idea:references
npm run test:idea:kmr
```

[制包脚本](../scripts/prepare-kmr.mjs)读取 `com.evil-kt.kmr` 的 `kmr-type`、`kmr-compiler`、`kmr-ide` 和 `kmr-k2`。版本固定为 `0.1.0-kjs.1-SNAPSHOT`，仓库目录默认为 `~/.m2/repository`，可通过 `KJS_MAVEN_LOCAL` 指定。修改 KMR 后先重新发布到本地。快照尚未发布到公共仓库。

## Book.title

原始 [Book 示例](../examples/idea-references) 有 10 处静态引用。`test:idea:kmr` 额外把 [roundtrip](../examples/idea-references/roundtrip) 中的三个文件放进隔离工程的 `src`，增加 4 处引用。

- [summary.ts](../examples/idea-references/roundtrip/summary.ts) 中的 `Pick<Book, "title">` 保留原声明来源。
- [ReadSummary.kt](../examples/idea-references/roundtrip/ReadSummary.kt) 通过导入别名接收返回值，分别在局部 `val` 和直接调用上读取属性。同名局部函数仍指向独立属性。
- [SummaryCard.vue](../examples/idea-references/roundtrip/SummaryCard.vue) 从模板读取投影。Vue 适配器只提交能映射回原始文档的位置。

同时验证类型错误、只读约束、无关同名字段、歧义拒绝、固定外部名、连续改名、撤销、重做和改名后的重新编译。

## 边界

- Kotlin 2.5.0 的编辑器首次反向声明生成在现有 Kotlin/JS FIR 会话中调用 KMR 的 `FirSnapshots.capture`。临时文件只用于导入。Kotlin 2.4.21 以及缺少 FIR 声明的入口继续使用导出键。CLI 的 K2 适配类不会打入 IDEA 插件。
- Node 在现有 TS 6 Program 中提取声明部分和派生成员，IDEA 用官方 K2 验证实际调用目标，KMR 负责来源查询与编辑预检。原生 Kotlin 重构处理器执行写入和撤销。
- 返回 Kotlin 的成员追踪目前限定为能证明来源的本地函数、直接调用或未显式标注类型的不可变局部变量。未实现任意控制流、任意泛型键或 KLIB 跨包的全量来源追踪。动态访问不参与自动编辑。
- 此实验不替换 TypeScript 类型求值、Kotlin/JS 后端、常驻编译服务或 Vite HMR。
