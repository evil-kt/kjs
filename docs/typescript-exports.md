# 从 Kotlin 向 TypeScript 导出 jsinfer

从 kjs `0.0.1` 起，JS 和 TS 默认可见当前环境中可导出的 Kotlin 公共声明。一个 npm 包同时为三种消费者提供入口。Node 或打包工具读取 `.mjs`，TypeScript 6 读取 `.d.mts`，Kotlin 读取含投影索引的 `.klib`。运行 `npm run pack:klib` 并解压 `release/typescript-consumer.tar.gz` 后，在 `typescript-consumer` 目录运行 `npm ci` 和 `npm run demo` 即可看到 `Ada/4 KJS/7 editor`。

从 0.19 起，这两个包也能通过 [@evil-kt/stdlib](shared-stdlib.md) 传递有 Kotlin 类身份的 `Pair`，并在另一个包里验证类型。

## 默认导出与主动隐藏

```kotlin
package catalog

import dev.kjs.JsIgnore

class Book(val id: Int, var title: String) {
    @JsIgnore val internalKey = "row-$id"
    fun rename(value: String) { title = value }
}

fun <T> identity(value: T) = value
suspend fun load() = Book(1, "海风来信")

@JsIgnore
fun lookupForKotlin(id: Int): String = id.toString()
```

```ts
import { Book, identity, load } from "virtual:kotlin"

const row: Book = identity(await load())
row.rename("新书名")
console.log(row.title)
```

| 声明 | JS / TS 入口 |
| --- | --- |
| 默认或显式 `public` 的函数、挂起函数、泛型、类、枚举、对象与属性 | 按 Kotlin/JS 的导出形式发布。挂起函数返回 Promise，扩展函数把接收者放到第一个参数 |
| 类成员 | 公开属性和方法随类导出，`@JsIgnore` 可隐藏单个成员或构造器属性 |
| 顶层属性 | ESM 下使用 `prop.get()` 和可写时的 `prop.set(value)`，CommonJS 保留命名空间属性 |
| 接口、类型别名、注解类和含 `reified` 类型参数的内联函数 | 接口可出现在 TS 类型声明中。纯类型或依赖编译期替换的声明不产生独立的 JS 调用入口 |
| `private`、`internal`、`external`、编译器合成声明和 KSP 生成文件 | 不参加自动导出。已有工具显式生成的 JS 入口仍按原规则处理 |
| `@JsIgnore` | 对声明关闭 JS 导出，Kotlin 调用和跨 KLIB 可见性保持原样 |
| `@file:dev.kjs.JsIgnore` | 整个文件退出自动导出，可以用原生 `@JsExport` 逐个公开，显式注解按 Kotlin 要求使用 `@OptIn` |
| `@file:dev.kjs.JsAutoExport` | 旧代码继续可编译，现在可以删除 |

同名重载必须有不同的 JS 名称。给重载添加 `@JsName("findById")`，或者把只给 Kotlin 的重载标成 `@JsIgnore`。同一实现面向多种结构的调用仍可以用 `@JsSignature` 表达。次构造器使用有名字的静态工厂，多条次构造器需要不同名称。

**升级时请检查公开 API。** 原来没有标注导出的公共辅助函数也会出现在入口里。只供模块内部使用的代码可改成 `internal` 或 `private`。外部 Kotlin 消费端还要用的代码可以保留 `public` 并添加 `@JsIgnore`。隐藏控制的是模块 API，无法保密已传给 JS 的实际对象或代码。`@JsName` 只改变名称。

迁移时可删除多余的 `@JsExport` 及配套的实验性 opt-in。原生 Kotlin 前端早于 kjs 的 IR 导出处理。显式导出的函数引用仅自动导出的类时，可能出现 `non-exportable return type` 警告。让函数与类都使用默认导出即可避免该提示。

规则适用于启用内置 kjs 插件的 Kotlin/JS 应用和库。显式 `compilerPlugins: []` 仍禁用插件。只生成 KLIB 的环境没有 JS 入口。处理本模块时，[IR 扩展](../compiler/fir/PublicInterop.kt)仅选择本轮声明的用户源码，在收集索引前添加导出信息。[链接入口](../compiler/backend/JsEntry.kt)在导出收集前按模块名过滤依赖的自动导出。仅移除同时带有 `@JsModuleExport` 标记的自动 `@JsExport`，保留显式注解与原始 KLIB。生产方的公开入口可以有自己的别名，消费方仍可从 Kotlin 调用它们，并决定自己的 JS 入口。真实 TS 声明、直接导入 `.kt` 和 IDEA 的未保存编辑使用相同的公开范围。复杂声明的实时渲染仍受 [IDEA 说明](live-typescript.md)中的限制。

[验证用例](../integration/auto-exports.test.mjs)覆盖 Kotlin 2.4.21 和 2.5.0、文件级隐藏、显式恢复、方法重载、普通和分文件链接、KLIB 下游隔离与热更新失败回滚。

## 公开引用的原始类型

通过透明导入获得的 npm 类型保留原始名称和泛型引用。例如 `Page<Book>` 可以恢复为 `import("models").Page<import("models").Book>`，别名可以恢复为 `import("models").Label`，构造器值可以恢复为 `typeof import("models").Box`。生产包应声明对应的运行时和类型依赖。本地类型在需要时用声明文件内部的类型别名表达。运行 `npm run test:named-klib` 验证。

## 一个调用如何跨过两个包

```ts
import { record, preset } from "@kjs-example/records"
import { field, badge } from "@kjs-example/lookup"

const user = preset()
const item = record(["user", user], ["role", "editor"])
const role = field(item, "role")               // "editor"
const card = badge(item)
const n = card.meta.rank.user.meta.rank       // number
```

| 函数 | Kotlin 源声明 | TypeScript 得到的规则 |
| --- | --- | --- |
| `records.record` | `@JsSignature` 和 `vararg Pair` | `const` 类型参数保留字面量，从元组列表映射出字段 |
| `records.preset` | Kotlin 表达式推断 | `{ meta: { rank: number }, name: string }`，字段可写 |
| `lookup.field` | `@JsSignature` | `K extends keyof T` 约束键，返回 `T[K]` |
| `lookup.badge` | `@JsSignature` | `Readonly` 只读外层，内层的 `rank` 保留实参类型，可选的 `note` 读取时需要检查 |
| `lookup.describe` | `@JsSignature` | 检查 `name` 和 `meta.rank` 的类型 |
| `lookup.preset` | Kotlin 表达式推断 | `code`、`meta` 和 `note` 只读，`meta.rank` 可写 |

`npm run pack:klib` 直接从 npm 压缩包提取 `records.d.mts` 和 `lookup.d.mts`，放在 `release/declarations/` 下。对照 [Records.kt](../examples/klib/records/src/Records.kt) 和 [Lookup.kt](../examples/klib/lookup/src/Lookup.kt) 可以看到两个 `preset` 均未提供 TS 签名。

## 在自己的库启用

在 `kotlin.json` 选择 `output.type = "library"`，保留默认的 ES 模块和 `compilerOptions.generateDts`，并启用内置的 kjs 编译器插件。若要把 KLIB 也复制到同一目录，设置 `output.includeKlib`。

```json
{
  "name": "records",
  "platform": ["kotlin", "es"],
  "compilerPlugins": ["kjs"],
  "output": { "type": "library", "dir": "dist", "includeKlib": true }
}
```

在 [package.json](../examples/klib/records/package.json) 中用 `exports["."].types`、`exports["."].import` 和 `kjs.libraries` 指向同一版本的三个文件。使用 `kjs compile` 构建。只需要 Kotlin 的库可继续选择 `"type": "klib"`。

## 信息来源与执行路径

1. [KlibIndex](../compiler/fir/KlibIndex.kt) 从 FIR 元数据提取类型。在 v2 符号索引增加可选的 `jsExport`，记录 JS 名称、每个参数及返回值对应的 `TsType`、可变参数位置及是否为 `Pair`。`@JsName` 可以更改公开名称。只有一份排序后的结构编号列表无法表达每个结构属于哪个位置。
2. [声明生成器](../tool/declarations.mjs) 解析 Kotlin 链接器的声明。具体类型沿当前模块及其依赖的 `TsType` 图恢复，包含嵌套、读写、可选、可空、数组和保留下来的联合分支。循环引用通过文件私有类型别名表示。Kotlin `Int` 面向 JS 输出为 `number`，KLIB 继续保存 `Int`。
3. 对带 `@JsSignature` 的函数，生成器复用同一条规则的原始 TS 声明，经 TS 6 解析为单一函数签名并按实际导出名打印。这样能保留 `const` 泛型、映射键、条件类型、默认类型参数和标准库别名。仅有一次调用的结果无法还原这些语义。签名必须能在生产环境解析，实际参数数量、剩余参数位置需兼容。
4. Kotlin 把可变参数编译成数组。ESM 入口按 TS 剩余参数规则收集参数。`Pair` 入口还会把二元组转换成 Kotlin 的 `Pair`，再调用原始函数体。Kotlin 内部仍使用原数组调用方式。Vite 的分模块开发构建会从独立的标准库模块导入构造器。
5. 依赖 KLIB 的已登记投影函数保留在原 npm 包的公开入口。链接时会从新模块清理这些隐式导出，避免两个 `preset` 互相覆盖。需要再导出时，写一个本模块的公开顶层函数并使用独立的名称。
6. CLI 在最终 TS 检查和发布前处理声明。IDEA 的反向声明生成、Vite 的开发构建也使用这套规则。常驻编译器在首轮记录导出契约，顶层签名和函数体的修改会使该会话重建。

## 复现与边界

- [挂起导出和回调](coroutines.md)在编译器生成的 Promise 内增强返回类型。`suspend fun <T> echo(x:T):T` 导出 `Promise<Awaited<T>>`，可空、只读与原生集合约束仍然生效。已有的普通 `Promise<T>` 返回值不会被再次包装。

- `npm run test:dts` 将两个上游分别打包并删除生产目录，在新工程安装两个业务包、共享运行时和 TypeScript 6。移走 KLIB 后，`tsc` 开启 `strict`、`noUncheckedIndexedAccess` 和 `exactOptionalPropertyTypes`，关闭 `skipLibCheck`。[精确类型断言](../examples/klib/typescript/src/inference.test.ts)验证 11 个结果。移除错误抑制注释后核对 12 个实际诊断。测试还覆盖第三个 Kotlin 模块再导出、IDEA 反向声明、错误时保留旧产物和 Vite 增量编辑。
- `npm run test:klib` 和 `npm run test:idea:klib` 做反向隔离，移走业务包的 JS 及全部 TS 声明。详见 [KLIB 验证](klib-projections.md)。
- `npm run pack:klib` 刷新本地包、三份声明和两个消费端压缩包。未上传 npm。
- [导出扩展](interop-round.md#klib-与公开类型)支持 ESM 和 CommonJS 的顶层函数、属性、类方法和由同一个实现提供的结构重载。方法的剩余参数桥、任意 Kotlin 集合和自定义参数转换仍有局限。未展开的远端成员、缺少具体视图的标记和不透明结构保守输出为 `unknown`。显式 `dynamic` 仍可对应 `any`。涉及生产端私有类型或外部声明时，函数作者仍需保证 TS 消费者能解析签名引用。
- `@JsSignature` 是作者提供的跨语言契约。kjs 不会证明任意 Kotlin 函数体满足其全部 TS 泛型语义。双包示例同时检查声明和真实的 JavaScript 行为。
