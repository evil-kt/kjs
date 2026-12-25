# 在两个 npm 包间共享 Kotlin/JS 运行时

`@evil-kt/stdlib@2.5.0` 是一个本地 npm 包。原型支持 Kotlin 2.5.0、ESM 和 ES2015。kjs 默认继续按应用或库内联需要的标准库代码。需要在独立链接的 npm 包之间传递 Kotlin 对象时，可以显式选择共享运行时。

使用普通的 ESM 命名导入即可让 Vite 在生产构建中裁剪未引用的运行时代码，无需安装专用 Vite 插件。双包示例中，最终 gzip 体积从 115,627 字节降到 3,056 字节，跨包的 Kotlin `is Pair` 仍然成立。

`0.32.0-collections.1` 使用 `kjs-js-collections-v2`。升级时请替换旧的本地 `@evil-kt/stdlib` 归档，重新构建依赖旧 ABI 的业务包。`npm run pack:klib` 同步更新仓库里的两份业务包和运行时。`npm run test:collections` 会核对普通共享模式与分文件模式下的 Map 和 Set 构造器身份，并从实际 Vite 产物执行读写。具体规则见[原生 Map 与 Set](native-interop.md#原生-map-与-set)。

`0.33.0-coroutines.3` 在共享标准库的 JS 实现中加入了[直接完成 Unit](coroutines.md#unit-的完成时序)的支持。本地包仍为 `@evil-kt/stdlib@2.5.0`，使用 `kjsStdlib.unitCompletion: 1` 标明支持这项调用约定。旧的调用方省略标记时仍取得原值。需要新约定的工程若链接到旧版共享包，kjs 会提示更新。

在仓库运行 `npm run pack:stdlib`，将生成的 `evil-kt-stdlib-2.5.0.tgz` 复制到消费端的 `vendor` 目录，然后运行 `npm install ./vendor/evil-kt-stdlib-2.5.0.tgz` 并重新链接应用。已有的 Kotlin KLIB 可以继续使用。

[运行时更新与类成员裁剪](interop-round.md#共享标准库与成员裁剪)记录同版本重复安装检查、HMR 更换运行时及书架基准。

## 复现

在安装好依赖的仓库根目录执行。

```sh
npm run demo:ts
npm run bench:stdlib
npm run test:stdlib
npm run test:dts
```

`npm run bench:stdlib -- --pack` 另生成 `release/stdlib-vite.tar.gz`。解压后进入 `stdlib-vite`，运行 `npm ci`、`npm run check` 和 `npm run bench`。该工程带有全部对照输入，不依赖 kjs 或 JDK。可以直接检查 `dist/embedded.mjs`、`dist/reference.mjs` 和 `dist/shared.mjs`。

`npm run pack:stdlib` 生成 `release/evil-kt-stdlib-2.5.0.tgz`。`npm run pack:klib` 也会生成该包，并把两个独立构建的业务包和标准库打进 `release/typescript-consumer.tar.gz`。在解压后的 `typescript-consumer` 目录运行以下命令。

```sh
npm ci
npm ls @evil-kt/stdlib
npm run check
npm run demo
```

两个业务包的标准库依赖都应显示 `deduped`。程序输出 `Ada/4 KJS/7 editor` 和 `Shared Kotlin Pair Ada 4`。详见 [TS 消费端](../examples/klib/typescript/src/main.ts)。

```ts
import { Pair } from "@evil-kt/stdlib"
import { entry } from "@kjs-example/records"
import { isEntry, entryRank } from "@kjs-example/lookup"

const pair = entry("Ada", 4)
pair instanceof Pair                    // true
isEntry(pair)                           // true
entryRank(pair)                         // 4
isEntry({ first: "Ada", second: 4 })      // false
```

[records](../examples/klib/records/src/Records.kt) 在 Kotlin 中通过 `name to rank` 创建对象。[lookup](../examples/klib/lookup/src/Lookup.kt) 通过 `value is Pair<*, *>` 检查对象身份。TypeScript 直接创建的 `new Pair("Ada", 4)` 也能通过。测试用另一个模块 URL 加载同一份运行时代码时，第二个构造器创建的对象会被第一个运行时拒绝。

## 在自己的包中启用

把标准库压缩包放到生产工程的 `vendor/`。在 `package.json` 中指定精确的 peer 版本，并把本地包作为开发依赖安装。使用共享 ESM 的最终应用应在 `dependencies` 中直接安装同一份压缩包。

```json
{
  "peerDependencies": { "@evil-kt/stdlib": "2.5.0" },
  "devDependencies": { "@evil-kt/stdlib": "file:./vendor/evil-kt-stdlib-2.5.0.tgz" }
}
```

在 `kotlin.json` 中选择共享标准库。

```json
{
  "name": "records",
  "platform": ["kotlin", "es"],
  "output": {
    "type": "library",
    "dir": "dist",
    "includeKlib": true,
    "stdlib": "@evil-kt/stdlib"
  }
}
```

[示例清单](../examples/klib/records/package.json) 额外使用了可选 peer，方便只读取业务 KLIB 的 Kotlin 应用跳过 JS 运行时依赖。JS 和 TS 使用者仍然需要安装该包。纯 Kotlin 示例从两份业务 KLIB 统一链接，无需加载这两份业务 ESM。

## 构建原理

- [标准库打包器](../packages/stdlib/pack.mjs) 将[从锁定源码生成的 kjs KLIB](native-interop.md) 作为链接根。普通分模块链接只保留当前客户端引用的跨模块导出。[打包时的编译器覆盖层](../packages/stdlib/RuntimeExports.kt) 把标准库中具名的定义加入导出集合，用 Kotlin 原有的算法生成跨模块符号。该修改仅用于生产标准库，生成的 JAR 和覆盖层不进入 npm 包。
- 包内 `stdlib.mjs` 提供共享实例。`stdlib.d.mts` 公开 Kotlin 生成的 `Pair`，编译器使用的带哈希的内部符号不属于手写 TS 接口。`kotlin-stdlib-js.klib` 和 JS 运行时共用 `kjs-js-collections-v2` ABI。导入时核对源码指纹、版本和各文件的 SHA-256。
- [链接辅助 KLIB](../packages/stdlib/Exports.kt) 使两端都按 JS 导出规则生成 `Pair` 的字段。没有这一约束，某些调用会读取 `first_1`，而公开对象仅有 `first`。该库只进入链接过程，消费端源码不可见。
- [业务链接](../tool/stdlib.mjs) 校验包内容和跨模块导入，改写标准库依赖，使用 Rolldown 合并其余模块。输出保留对共享包的 ESM 引用。构建期间 Kotlin 仍会临时生成分模块 JS。不能据此推断编译更快。
- 共享模式关闭 Kotlin 整程序 DCE。它可能改变构造器的调用约定，曾使 `IllegalArgumentException` 的构造失败。由 JS 打包器继续裁剪。[回归用例](../integration/stdlib.test.mjs)覆盖列表、Map、异常、Unit 和未直接导出的 Pair。

## Tree Shaking

[制包转换](../packages/stdlib/tree-shaking.mjs)使用 TypeScript 的 JS 语法树，只处理锁定的 Kotlin/JS 标准库输出。转换不读业务代码，保持 kjs KLIB 原样，两个业务包仍按原符号名导入。

1. Kotlin 在顶层生成 701 次类元数据注册和 38 次原型赋值。转换把每个类、它的原型方法和元数据放进同一个带 `@__PURE__` 注释的工厂调用。Vite 可以整体删除无引用的类。保留的类仍执行原来的初始化语句，原型赋值和接口复制按编译器给出的顺序运行。
2. 顶层常量的赋值改为原位初始化声明，保留 `var` 提升。只对可识别的分配和常量计算使用纯调用标记。`Char` 与 `Long` 的首个常量还会初始化伴生对象和状态，这三个值共用一次初始化，单独导入其中任意一个也会保留这一步。
3. 数字哈希中，`(x | 0) === x` 已证明值可表示为 32 位整数。在这个分支直接返回 `x | 0`，保留负零转换语义，也避免仅为该转换引入装箱的 `Long`、区间和算术实现。其他路径继续使用原转换。
4. 跳过 18 个只为 ES2015 已有内建方法提供兼容实现的单条件代码块。保留 `globalThis` 和类型化数组的多步兼容逻辑。没有把整个模块标记为无副作用。

打包核对全部 7,823 个导出的名称与 JS 类型。测试还检查类元数据、哈希边界值、仅引用伴生对象或初始化状态时的结果，以及 Vite 实际打包后的 Kotlin 跨包行为。代码生成结构不符合预期时，制包会拒绝已知不安全的变换。

## 体积与限制

[准备脚本](../scripts/bench-stdlib.mjs)用同一份 Kotlin 源码分别构建内联库与共享库。两次共享构建只切换标准库转换前后的 ESM，使用相同业务包。原始运行时仅用于对照，不放进标准库 npm 包。[Vite 脚本](../examples/klib/vite/bench.mjs)对同一 [TypeScript 入口](../examples/klib/vite/compare.ts)使用 Vite 8.4.4、ES2020 和压缩设置，再用 Node 的 gzip 测量。每次必须生成单个无外部导入的可执行模块。下表单位为字节。

| 模式 | records.mjs | lookup.mjs | Vite 产物 | gzip | 跨包 `is Pair` |
| --- | ---: | ---: | ---: | ---: | --- |
| 内联 | 21,566 | 21,253 | 12,642 | 3,502 | false |
| 共享，转换前 | 795 | 491 | 536,453 | 115,627 | true |
| 共享，支持 Tree Shaking | 795 | 491 | 8,175 | 3,056 | true |

前两列只计各业务包的 JS。共享模式的最终两项体积包含一份实际使用的标准库代码。脚本会执行每个产物，检查类型身份，并限制共享包的原始体积和 gzip 体积各自不超过内联模式的 115%。另一个[完整应用入口](../examples/klib/typescript/src/main.ts)也通过了生产打包和执行验证。

收益取决于调用的标准库功能。npm 包仍包含完整 ESM 与编译用 KLIB，压缩包约 4.0 MB。Node 直接加载及枚举整个命名空间等用法不享受相同的裁剪收益。

不同版本、不同模块 URL 或被其他打包器再次内联的运行时不能保证同一身份。当前只验证了上述编译器和导出类型，未承诺跨 Kotlin 版本或任意导出类的二进制兼容。

## KVUE 书架

启用 `output.stdlib` 的书架已接入常驻 FIR、IR 和组件热更新。开发构建保留 Kotlin 增量链接器的工作目录，在 Vite 读取的输出目录用一个稳定的 ESM 文件转发标准库导出。应用和 KVUE 依赖都经过同一入口。生产构建继续使用标准库的可裁剪 ESM。

[实际书架对照](../benchmarks/kvue-stdlib.md)中，Tree Shaking 减少了约一半的共享版 gzip 体积，但仍比内联大约 40%。按应用实际用到的库和跨包身份需求选择模式。使用 `npm run pack:shelf:shared` 可生成独立的共享版书架工程。
