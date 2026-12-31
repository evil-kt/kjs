# KMR JavaScript 后端

这个实验在独立的 Kotlin Multiplatform 工程中编译。前端依赖 KMR 发布的 `kmr-ir-common.zip`，其中包括 Common Kotlin 解析器、Resolve、FIR2IR 和 IR 节点。编译器与 KJS 的 JVM 插件分开加载，避免两套 `org.jetbrains.kotlin` 类互相覆盖。

## 构建前端

在 KJS 仓库根目录运行。默认 KMR 检出目录与 KJS 平级。开发构建使用 JDK 21、Kotlin 2.5.0 和 KMR 的 Gradle wrapper。首次构建需准备 Maven 依赖。

```sh
export KMR_HOME="$(cd ../kmr && pwd)"
"$KMR_HOME/gradlew" -p "$KMR_HOME/compiler/ir" :commonSourcesZip
"$KMR_HOME/gradlew" -p compiler/kmr :frontend:compileKotlinWasmJs --max-workers=2
```

已有独立源码包时也可以设置 `KMR_IR_SOURCES` 为 ZIP 的绝对路径并使用本机 Gradle。解压目录和编译结果都在忽略的 `build/` 下。KJS 的 `vendor/kmr` 仍负责现有 IDE 和 JVM 入口需要的源文件。
