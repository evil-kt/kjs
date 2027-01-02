# Kotlin 前端源码

此目录保存 WebStorm 插件所需的 Kotlin 编译器和编辑器适配源码。Gradle 直接编译这些文件，构建不需要检出 KSharp、安装 Rider 或准备本地 FIR JAR。

构建优先复用 `KJS_CACHE/files/<SHA-256>/<文件名>` 中的 `kotlin-analysis-api-surface` 和 `kotlin-analysis-api-implementation`，缓存根目录默认是 `~/.cache/kjs/v1`。未命中时由 Gradle 从 Maven Central 解析。两种来源都要通过 [Kotlin 2.5.0 输入校验](../../build.gradle.kts)。

源码取自 [KSharp 的独立前端](https://github.com/IceCream-QAQ/KSharp/tree/e68cda80b67c107350fb325223bf778516fd3996/KSharp)，已核对与该提交生成的适配源码一致。保留原始版权头，归档附带 [Apache 2.0 许可证](licenses/Apache-2.0.txt) 和 [NOTICE](licenses/NOTICE.txt)。

| 目录 | 来源与用途 |
| --- | --- |
| `psi/` | Kotlin 2.5.0 编译器源码，由 KSharp 的 `spikes/marketplace-interop/adapt.py` 适配。包含 Kotlin PSI、FIR 及其依赖的类型系统，去掉了对 Java 插件的要求。 |
| `editor/` | JetBrains `intellij-community` 的 `idea/262.10968.63`，使用 KSharp 的 `spikes/rider-kotlin-source/upstream.json`、`editor.patch` 和 `standalone/tools/editor.py` 生成。保留语法高亮、折叠、括号、注释和 PSI 编辑所需部分。 |

[打包工具](../../tools/FirRuntime.java) 根据 kjs 插件实际引用的类和反射入口计算依赖。适配源码优先于上游同名类。更新 Kotlin 时需同步核对输入摘要、插件的反射入口、原始声明与许可，复跑平台测试和 Plugin Verifier。
