# 从 Kotlin 向 TypeScript 导出 jsinfer

kjs `0.18.0-dts.1` 支持把显式标记 `@JsExport` 的顶层函数导出到 ESM。一个 npm 包同时为三种消费者提供入口。Node 或打包工具读取 `.mjs`，TypeScript 6 读取 `.d.mts`，Kotlin 读取含投影索引的 `.klib`。运行 `npm run pack:klib` 并解压 `release/typescript-consumer.tar.gz` 后，在 `typescript-consumer` 目录运行 `npm ci` 和 `npm run demo` 即可看到 `Ada/4 KJS/7 editor`。

从 0.19 起，这两个包也能通过 [@evil-kt/stdlib](shared-stdlib.md) 传递有 Kotlin 类身份的 `Pair`，并在另一个包里验证类型。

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
5. 依赖 KLIB 的已登记投影函数保留在原 npm 包的公开入口。链接时会从新模块清理这些隐式导出，避免两个 `preset` 互相覆盖。需要再导出时，写一个本模块的 `@JsExport` 顶层函数并使用独立的公开名称。
6. CLI 在最终 TS 检查和发布前处理声明。IDEA 的反向声明生成、Vite 的开发构建也使用这套规则。常驻编译器在首轮记录导出契约，顶层签名和函数体的修改会使该会话重建。

## 复现与边界

- `npm run test:dts` 将两个上游分别打包并删除生产目录，在新工程安装两个业务包、共享运行时和 TypeScript 6。移走 KLIB 后，`tsc` 开启 `strict`、`noUncheckedIndexedAccess` 和 `exactOptionalPropertyTypes`，关闭 `skipLibCheck`。[精确类型断言](../examples/klib/typescript/src/inference.test.ts)验证 11 个结果。移除错误抑制注释后核对 12 个实际诊断。测试还覆盖第三个 Kotlin 模块再导出、IDEA 反向声明、错误时保留旧产物和 Vite 增量编辑。
- `npm run test:klib` 和 `npm run test:idea:klib` 做反向隔离，移走业务包的 JS 及全部 TS 声明。详见 [KLIB 验证](klib-projections.md)。
- `npm run pack:klib` 刷新本地包、三份声明和两个消费端压缩包。未上传 npm。
- 已覆盖顶层 ESM 函数。类成员、顶层属性、同一 IR 签名的重载、任意 Kotlin 集合和用户自定义 JS 参数转换仍有局限。未展开的远端成员、缺少具体视图的标记和不透明结构保守输出为 `unknown`。显式 `dynamic` 仍可对应 `any`。涉及生产端私有类型或外部声明时，函数作者仍需保证 TS 消费者能解析签名引用。
- `@JsSignature` 是作者提供的跨语言契约。kjs 不会证明任意 Kotlin 函数体满足其全部 TS 泛型语义。双包示例同时检查声明和真实的 JavaScript 行为。
