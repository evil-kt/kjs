# @evil-kt/kjs

通过 npm、TypeScript 6 和 Vite 构建 Kotlin/JS 应用与库。命令行使用 `kjs`。适用于 Node.js 22.14+，Windows 下请使用系统 JDK 21。

## 安装

```sh
npm install -D @evil-kt/kjs
npx kjs --version
```

首次直接安装时，kjs 会尝试在项目根目录创建 `kotlin.json` 并预取工具链，已有配置会保留。若禁用了安装脚本，可以执行 `npx kjs init` 和 `npx kjs setup`。默认先检查 `JAVA_HOME`，再检查 `PATH` 中的 `java`。找不到能启动的 Java 21 或更高版本时，才会复用缓存或下载托管 JRE。首次构建仍需准备 Kotlin 编译器和项目依赖。

CLI 0.0.9 保留对 IDEA 插件 0.0.8 的兼容性。编辑嵌入文档中的 Kotlin 请使用 0.0.9 或更高版本的插件，并安装提供 `embeddedKotlin` 的项目适配器。WebStorm 2026.3 用户可以安装 [WebStorm 预览版](https://github.com/evil-kt/kjs/blob/v0.0.9/experiments/webstorm/README.md)。插件 ID 已更改，升级时请先卸载旧 ID 的插件。

使用 IntelliJ IDEA 2026.3 时，从 [GitHub Releases](https://github.com/evil-kt/kjs/releases) 获取兼容的 kjs 插件 ZIP。在 **Settings → Plugins → ⚙ → Install Plugin from Disk** 安装，重启后直接打开工程目录。支持项目语言包的宿主会在工程受信任后，从本地 CLI 加载 JVM 类型推断和投影实现。状态栏可查看版本和摘要。仅信任你认可的项目及其依赖。详见[兼容性和宿主职责](https://github.com/evil-kt/kjs/blob/master/idea/README.md)。

安装钩子和 `kjs init` 为新工程默认写入 `"platform": ["kotlin", "es"]`，提供 Kotlin 标准库和 ES2022 基础类型。如果原来只启用了 `"kotlin"`，可在加入 JS/TS 时把 `"es"` 加入平台列表。

新建 `src/Book.kt`。

```kotlin
import dev.kjs.JsIgnore

class Book(val title: String)
fun current() = Book("海风来信")

@JsIgnore
fun key(book: Book) = book.title.lowercase()
```

使用默认 `kotlin.json` 编译并调用公开入口。

```sh
npx kjs compile
node --input-type=module -e 'import {current} from "./.kjs/current/app.mjs"; console.log(current().title)'
```

再创建 `src/main.ts`，再次执行 `npx kjs compile` 即可检查调用方，无需另建 `tsconfig.json`。

```ts
import { current } from "./Book.kt"

export const title: string = current().title
```

## 排查工程配置

运行 `npx kjs env --explain` 查看平台和配置来源，`npx kjs deps --explain` 查看包及插件筛选。`npx kjs why @evil-kt/stdlib` 解释运行时选择。在已声明 Vue 依赖的工程中，`npx kjs why 'vue#Ref'` 定位实际声明。包内提供有效的声明映射和源文件时，`source` 给出源码位置，IDEA 的 **Go to Declaration** 优先打开源码。以上命令不执行第三方插件。

## 标准库与协程

在 `kotlin.json` 的每个环境内单独配置。使用 Vite 的浏览器应用可以这样写。

```json
{
  "platform": "browser",
  "coroutines": true
}
```

- `kotlin`、`browser`、`node` 和 `bun` 都启用 Kotlin 标准库。省略平台或选择 `none` 不会自动引入标准库。
- Kotlin 2.5.0、ES2015 及以上的 ESM 工程默认按 Kotlin 文件输出，统一使用 `@evil-kt/stdlib`。保留生成的子目录和入口文件，交给 Vite、Bun 或其他打包器做 Tree Shaking。直接运行 ESM 时要能解析标准库。
- 基础 `suspend` 和 `Promise.await()` 无需额外配置。`"coroutines": true` 会让 kjs 获取 `@evil-kt/coroutines` 中的预编译 KLIB 和适配层，供 Kotlin 2.5.0、ES2015 及以上目标使用。

`@evil-kt/stdlib` 和 `@evil-kt/coroutines` 独立发布到 npm。kjs 自动选择项目的 npm、pnpm、Yarn、Bun 或 Deno 下载并校验对应版本。无需手动安装这两个包。使用 `kjs env` 查看管理器和库版本，`kjs setup` 准备缓存，随后可运行 `kjs compile --offline`。

镜像和认证沿用包管理器配置。可用 `package.json` 的 `packageManager` 字段固定管理器，或通过 `KJS_PACKAGE_MANAGER` 临时指定。kjs 本身运行在 Node.js 上。kjs 会在项目的 `node_modules/@evil-kt/stdlib` 创建指向已校验缓存的软链接，需要可写的 `node_modules`。详见[包管理器支持](https://github.com/evil-kt/kjs/blob/master/docs/npm-release.md#项目如何取包)。

准备好标准库后，JS 和 TS 可以直接导入 `Pair`。

```ts
import { Pair } from "@evil-kt/stdlib"

const item = new Pair("Ada", 4)
item.first.toUpperCase()
item.second.toFixed()
```

使用同一份标准库时可以跨语言使用 `instanceof` 和 Kotlin 的 `is` 判断。请从旧项目中删除 `output.stdlib`。依赖重装后如果链接被清理，`kjs setup` 或重新构建会恢复它。

## Vite

浏览器项目可在 `kotlin.json` 中设置 `"platform": "browser"`。使用已有的 Vite 8 项目时，在 `vite.config.ts` 注册插件。

```ts
import { defineConfig } from "vite"
import { kotlinJs } from "@evil-kt/kjs/vite"

export default defineConfig({ plugins: [kotlinJs()] })
```

在应用中通过 `import { current } from "virtual:kotlin"` 使用 Kotlin 的公开导出。也可以用 `npx kjs dev` 或 `npx kjs build` 自动加载插件，两种方式选其一。

[使用指南](https://github.com/evil-kt/kjs/blob/master/docs/guide.md) · [示例](https://github.com/evil-kt/kjs/tree/master/examples) · [问题反馈](https://github.com/evil-kt/kjs/issues)

本项目采用 Apache-2.0 许可证。第三方声明见包内 `THIRD_PARTY_NOTICES.md`、`packages/stdlib/NOTICE` 和 `packages/coroutines/NOTICE`。
