# 在两个 npm 包间共享 Kotlin/JS 运行时

应用只安装 `@evil-kt/kjs`。Kotlin 2.5.0 的原生标准库由 kjs 通过[项目的包管理器](npm-release.md#项目如何取包)从 npm 获取 `@evil-kt/stdlib@0.0.4-2.5.0`。Kotlin 2.5.0 的 ESM 产物默认共用该运行时。

```json
{
  "name": "records",
  "platform": ["kotlin", "es"],
  "output": { "type": "library", "dir": "dist", "includeKlib": true }
}
```

在项目根目录运行 `kjs setup`。kjs 会把 `node_modules/@evil-kt/stdlib` 链接到按版本和摘要校验的缓存目录（Windows 使用目录联接）。原生标准库支持 Kotlin 2.5.0 和 ES2015、ES2020 的 ESM 输出。生成的 ESM 和 TypeScript 声明从 `@evil-kt/stdlib` 导入，按文件编译还使用 `@evil-kt/stdlib/per-file`。旧入口 `@evil-kt/kjs/stdlib` 保留为转发模块。

```ts
import { Pair } from "@evil-kt/stdlib"
import { entry } from "@kjs-example/records"
import { isEntry } from "@kjs-example/lookup"

const pair = entry("Ada", 4)
pair instanceof Pair                // true
isEntry(new Pair("Ada", 4))         // true
```

kjs 默认按 Kotlin 源文件生成实现模块，公开导出通过适配器和统一的 ESM 入口提供。若要兼容只分发一个业务 ESM 的库，使用 `compilerOptions.freeCompilerArgs: ["-Xir-per-module"]`。两种布局都按包名引用标准库。`output.stdlib` 已移除，旧项目应删除这个选项。Kotlin 2.4.21、ES5 以及非 ESM 输出仍走兼容链接路径，无法保证与 Kotlin 2.5.0 的 npm 运行时共享对象身份。

当前公开类型声明包含 `Pair` 和列表、集合、映射的 Kotlin 接口。若希望 TypeScript 6 在首次输入 `new Pai` 时就提示导入，可在已有的 `tsconfig.json` 的 `compilerOptions.types` 列表中追加 `"@evil-kt/stdlib"`，或在项目已有的声明文件中引入该模块。已有业务声明引用 `Pair` 时通常无需额外配置。kjs 不改写项目的 tsconfig、npm 清单或锁文件。

使用 Vite 打包时，kjs 可以只放在开发依赖中。如果直接用 Node 执行未打包的共享 ESM，部署环境也需要能解析同一份 `@evil-kt/stdlib`。链接指向本机缓存，不能直接复制到另一台机器使用。依赖重装后可用 `kjs setup` 重建链接。

如果项目已有同名包或自行管理的软链接，kjs 会保留它。共享构建遇到冲突会给出诊断。项目也可显式安装匹配的 `@evil-kt/stdlib`。kjs 会检查 ABI、摘要和物理模块路径。

`npm run test:npm` 从新装的发布包分别链接 records 和 lookup，验证按模块与按文件生成的代码共用 `Pair`，并在 Node 与 Vite 产物中实际执行。需要结构化并发时可同时启用 [`coroutines`](coroutines.md#可选的结构化并发)。

## 工作区

从应用目录运行 `kjs setup`。对于提升的依赖、隔离安装的包和指向同级工作区的链接，kjs 从实际的 ESM 入口检查标准库。若库位于应用目录之外的同一个工作区，kjs 会在共同的工作区根目录补建标准库链接。已有的用户链接和包会保留。运行时物理路径不同会报错，即使版本相同。

`kjs why 包名` 可以查看各条依赖路径。多个链接指向同一个包目录时只加载一次。多个版本按各自物理目录查找依赖。如果两个版本提供同名但内容不同的 KLIB 或相同类名的不同 JVM 服务实现，诊断会列出两处来源。根目录的包清单、工作区配置和锁文件也参与编译输入检查。

安装好三个管理器后，在仓库根目录运行 `KJS_TEST_WORKSPACES=pnpm,bun node --test integration/workspace.test.mjs`，验证 npm 提升和两种隔离布局下的 Node、Vite 与 `Pair` 身份。测试使用常规 `node_modules` 布局。

## 独立运行时兼容测试

纯 TypeScript 消费端只安装两个业务包及其匹配的 `@evil-kt/stdlib@0.0.4-2.5.0`，不安装 kjs 或 JVM。两个生产者都使用同一份运行时清单。

[运行时更新与类成员裁剪](interop-round.md#共享标准库与成员裁剪)记录同版本重复安装检查、HMR 更换运行时及书架基准。

### 复现

在安装好依赖的仓库根目录执行。

```sh
npm run demo:ts
npm run bench:stdlib
npm run test:stdlib
npm run test:dts
```

`npm run bench:stdlib -- --pack` 另生成 `release/stdlib-vite.tar.gz`。解压后进入 `stdlib-vite`，运行 `npm ci`、`npm run check` 和 `npm run bench`。该工程带有全部对照输入，不依赖 kjs 或 JDK。可以直接检查 `dist/reference.mjs` 和 `dist/shared.mjs`。

`npm run pack:stdlib` 生成 `release/evil-kt-stdlib-0.0.4-2.5.0.tgz`。`npm run pack:klib` 把两个独立构建的业务包和标准库打进 `release/typescript-consumer.tar.gz`。在解压后的 `typescript-consumer` 目录运行以下命令。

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

[测试打包脚本](../scripts/klib.mjs)为纯 TS 测试生成可选 peer，方便只读取业务 KLIB 的 Kotlin 应用跳过独立的 JS 运行时依赖。纯 Kotlin 示例从两份业务 KLIB 统一链接，无需加载这两份业务 ESM。

## 构建原理

- [标准库打包器](../packages/stdlib/pack.mjs) 将[从锁定源码生成的 kjs KLIB](native-interop.md) 作为链接根。普通分模块链接只保留当前客户端引用的跨模块导出。[标准库链接入口](../packages/stdlib/StdlibLink.kt)向 Kotlin 2.5.0 的 `CrossModuleDependenciesResolver` 传入一个虚拟消费模块。它请求标准库 `definitions` 与 `nameBindings.keys` 交集内的全部符号。解析器按原有算法命名，kjs 检查导出是否一一对应，随后丢弃虚拟模块，只写出真实模块。
- [制包和应用链接](../compiler/backend/RuntimeCalls.kt)共用[协程互操作规则](../compiler/backend/CoroutineInterop.kt)。标准库中的 `iterator` 和 `DeepRecursive` 也需要挂起回调适配器。缺少这两处转换会让 Kotlin 2.5.0 的 ESM 导出从 7794 个减少到 7792 个。制包使用原版编译器类，沿用 Kotlin 的阶段顺序和符号编号。升级 Kotlin 时需要复核挂起函数桥接阶段与输出布局。
- 包内 `stdlib.mjs` 提供共享实例。`stdlib.d.mts` 公开 Kotlin 生成的 `Pair`，编译器使用的带哈希的内部符号不属于手写 TS 接口。`kotlin-stdlib-js.klib` 和 JS 运行时共用 `kjs-js-collections-v2` ABI。导入时核对源码指纹、版本和各文件的 SHA-256。
- [链接辅助 KLIB](../packages/stdlib/Exports.kt) 使两端都按 JS 导出规则生成 `Pair` 字段以及 List、Map、Set 的只读和可变视图方法。没有这一约束，某些调用会读取 `first_1`，而公开对象仅有 `first`。该库只进入链接过程，消费端源码不可见。
- [业务链接](../tool/stdlib.mjs) 校验包内容和跨模块导入，改写标准库依赖，默认保留文件间的 ESM 导入。在显式按模块输出时使用关闭 Tree Shaking 的 Rolldown 合并其余模块。输出保留对共享包的 ESM 引用。构建期间 Kotlin 仍会临时生成分模块 JS。不能据此推断编译更快。
- 共享模式关闭 Kotlin 整程序 DCE。它可能改变构造器的调用约定，曾使 `IllegalArgumentException` 的构造失败。由 JS 打包器继续裁剪。[回归用例](../integration/stdlib.test.mjs)对照已发布的同一 Kotlin ABI，核对两个 ESM 入口的 7794 个导出、TypeScript 声明及初始化行为，并在按文件和按模块编译的消费端交叉验证 `Pair` 构造器、集合、异常与 `Unit` 身份。

## Tree Shaking

[制包转换](../packages/stdlib/tree-shaking.mjs)使用 TypeScript 的 JS 语法树，只处理锁定的 Kotlin/JS 标准库输出。转换不读业务代码，保持 kjs KLIB 原样，两个业务包仍按原符号名导入。

1. Kotlin 在顶层生成 701 次类元数据注册和 38 次原型赋值。转换把每个类、它的原型方法和元数据放进同一个带 `@__PURE__` 注释的工厂调用。Vite 可以整体删除无引用的类。保留的类仍执行原来的初始化语句，原型赋值和接口复制按编译器给出的顺序运行。
2. 顶层常量的赋值改为原位初始化声明，保留 `var` 提升。只对可识别的分配和常量计算使用纯调用标记。`Char` 与 `Long` 的首个常量还会初始化伴生对象和状态，这三个值共用一次初始化，单独导入其中任意一个也会保留这一步。
3. 数字哈希中，`(x | 0) === x` 已证明值可表示为 32 位整数。在这个分支直接返回 `x | 0`，保留负零转换语义，也避免仅为该转换引入装箱的 `Long`、区间和算术实现。其他路径继续使用原转换。
4. 跳过 18 个只为 ES2015 已有内建方法提供兼容实现的单条件代码块。保留 `globalThis` 和类型化数组的多步兼容逻辑。没有把整个模块标记为无副作用。

打包核对每个导出的名称与 JS 类型。测试还检查类元数据、哈希边界值、仅引用伴生对象或初始化状态时的结果，以及 Vite 实际打包后的 Kotlin 跨包行为。代码生成结构不符合预期时，制包会拒绝已知不安全的变换。

## 体积与限制

[准备脚本](../scripts/bench-stdlib.mjs)对相同业务包分别使用原始和整理过的标准库 ESM，由 Vite 完成 Tree Shaking 并执行两个产物。以下是旧版测量数据，内联一行仅保留为历史参照。

| 模式 | records.mjs | lookup.mjs | Vite 产物 | gzip | 跨包 `is Pair` |
| --- | ---: | ---: | ---: | ---: | --- |
| 内联 | 21,566 | 21,253 | 12,642 | 3,502 | false |
| 共享，转换前 | 795 | 491 | 536,453 | 115,627 | true |
| 共享，支持 Tree Shaking | 795 | 491 | 8,175 | 3,056 | true |

前两列只计业务包的 JS。后两列统计打包后实际保留的代码。另一个[完整应用入口](../examples/klib/typescript/src/main.ts)也会通过生产打包和运行时验证。

收益取决于调用的标准库功能。npm 包仍包含完整 ESM 与编译用 KLIB，压缩包约 4.0 MB。Node 直接加载及枚举整个命名空间等用法不享受相同的裁剪收益。

不同版本、不同模块 URL 或被其他打包器再次内联的运行时不能保证同一身份。当前只验证了上述编译器和导出类型，未承诺跨 Kotlin 版本或任意导出类的二进制兼容。

## KVUE 书架

当前书架按源文件输出。修改页头逻辑只更新 `ShelfHeader.mjs`，组件工厂和公开导出适配器共享这次更新。Vite 负责最终裁剪和打包。参见[新版对照与浏览器测量](../benchmarks/kvue-esm/README.md)。
