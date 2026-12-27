# KLIB 内的 jsinfer 类型契约

kjs `0.18.0-dts.1` 的 [KL-01 至 KL-03](../TODO.md#2-跨模块与-klib) 已接入 CLI 和 IDEA。每个业务包提供一份 KLIB、JS 及 [TS 声明](typescript-exports.md)。Kotlin 只使用 KLIB 和用于发现该文件的 npm 清单。消费端使用应用自己的 Kotlin 标准库、kjs 工具链和按版本共享的标记 KLIB。上游源码、TS 声明文件、构建缓存和长驻服务都可以移除。

[两个独立包的示例](../examples/klib/README.md)通过 `npm run pack:klib` 生成带锁文件的独立消费端 `release/klib-starter.tar.gz`。业务库的 JS 入口复用 [@evil-kt/stdlib](shared-stdlib.md)。Kotlin 示例只读取 KLIB，可独立链接。上游用 `["kotlin", "es"]` 编译 TypeScript 6 规则，下游用 `"kotlin"`，无 TS 入口、TS 类型根和平台声明库。`typescript.fallback` 设为 `"error"`，`generateDts` 设为 `false`。

## 原生类型的再导出

0.0.6 的 [三段消费用例](../integration/native-relay.test.mjs)先用普通 Kotlin/JS 生产带 `@JsType` 的包装库，再通过 kjs 库导出引用与对象字段。最后一个工程只读取两个 KLIB、包清单和外部库本身的类型依赖。它不需要生产者的 Kotlin 源码、临时 TS 声明或原编译进程。运行 `node --test integration/native-relay.test.mjs` 可检查原生引用、委托和导出类型。

具名外部类型携带模块、导出名、Kotlin 类、契约版本、载荷权限和实参。恢复时核对声明。外部签名引用的 npm 类型仍需由应用依赖提供。若上游 KMP 已把外部函数返回的同类引用推断为又一层包装，链接器无法复原调用现场。对于单个载荷参数、同一输入和返回包装的这种二义情况，kjs 保守拒绝链接并指出来源。请在上游显式传递原引用，或用 kjs 重新分析调用。

## 两类信息如何传递

| 声明或调用 | KLIB 中的信息 | 下游的工作 |
| --- | --- | --- |
| `example.records.preset()` | `jsinfer` 返回类型、`@JsView` 引用和表中两条记录 | 从注册表读取 `name: String`、`meta.rank: Int` 并保留可写性 |
| `example.lookup.preset()` | 独立的结构标识，`code` 只读，`note` 可选 | 区分两个同名函数，保留 `String?` 与 `Int` |
| `record("profile" to preset())` | `record` 的泛型映射规则，`preset` 的返回类型引用 | 只生成新的外层结构 |
| `field(user.meta, "rank")` | `<T, K extends keyof T>(value: T, key: K): T[K]` 及已解析的规则 | 本地求 `keyof T`、检查实参并计算 `T[K]` |
| `badge("gold")` | 泛型规则和 `Readonly` 的定义表 | 用新类型参数得到 `meta.rank: String`，上游调用过的 `badge(7)` 仍为 `Int` |

[工具链](../src/toolchain.ts)按 Kotlin 版本、源码和依赖摘要缓存内置库。`@JsView` 和 `jsinfer` 由[运行时标记](../tool/JsSignature.kt)提供。`@JsSignature` 与 `@JsIgnore` 默认从[共享源码](../tool/annotations/Annotations.kt)一起编入。若依赖已提供[独立注解包](../packages/annotations/README.md)，工具链只使用该包的定义。KSP、FIR、链接器、增量进程和 IDEA 共享同一份类路径。

普通 KMP 库可以在 `dynamic` 函数上保留二进制 `@JsSignature`。它不需要生成下文的投影索引。消费端首次解析签名字符串，按调用实参求值。已由 kjs 编译的 KLIB 还可以直接携带预解析规则。

## 命名类型与泛型类

存在命名声明时使用索引 v3。原有结构投影继续使用 v2，可读取 v1 索引。`catalog` 保存公开签名可达的声明、类型参数、约束和方法重载。成员引用按声明 ID 相连，应用记录保存实参和公开的 npm 名称。IR 里的实例仍为原始 JS 对象。消费者可以从 `Box<Book>` 恢复 `get<K extends keyof Book>(key: K)`，也可以接收构造器值。索引不携带生产者文件路径、编译器对象或加载构造器的指令。

运行 `npm run test:named-klib` 检查独立 TS 消费端，再删除类型声明和 Kotlin 生产包的源码、JS 入口，验证 KLIB 消费、错误键、只读属性及共享列表身份。详见[命名类型](named-types.md)。

## 写入和加载

1. [KlibIndex](../compiler/fir/KlibIndex.kt) 在 FIR 解析完成、局部类型擦除之前访问声明。它从函数和属性签名收集可达的结构及跨模块引用，读取实际的注解常量。未在生产包中调用过的泛型也会保留规则。函数体和具体调用记录不会放进索引。
2. [TypeProjection](../compiler/fir/TypeProjection.kt) 为模块内的相同记录复用表项。独立模块保持各自的结构标识，同一个 `jsinfer` 分类器可用于所有记录。表中保留读写类型、可选标记、数值类型和可用的联合分支。`@JsView` 指向具体表项，嵌套结构通过键引用。
3. [制包逻辑](../tool/klib.mjs) 将格式号（结构表为 2，带命名声明的表为 3）、`irVersion: "kjs-ts-3"`、`module`、`symbols`、`types` 和 `references` 写入 KLIB 内部的 `default/resources/kjs/projections.json`。符号标识包含模块、种类、限定名和参数摘要。TS 签名位置及定义引用重定位到该规则自己的表中。符号与结构各有 SHA-256，`default/manifest` 另存索引整体摘要。npm 的 `kjs.integrity` 在制包完成后计算，覆盖整个 KLIB。
4. [依赖扫描](../src/packages.ts) 在原有 KLIB 发现流程中读取清单和资源。普通 KLIB 不需要索引。声明了摘要却缺失资源、摘要不匹配、版本不兼容、重复结构标识和失效的跨库引用都会报错。当前限制单个索引 4 MiB、类型树深度 96 层。摘要用于一致性校验。
5. CLI、IDEA 和开发编译器均经 [prepareInputs](../tool/compile.mjs) 加载相同的规则。Node 生成当前环境的临时快照，[JVM](../compiler/fir/TypeModel.kt) 按限定名和签名常量查找已解析的规则。纯 KLIB 消费端可直接创建快照，遇到确需 TS 的请求才创建 TS Language Service。通用规则求值仍遵循该环境的回退策略。
6. [FIR](../compiler/fir/TsView.kt) 从 `@JsView` 恢复类型属性，对当前接收者按需生成成员符号。[IR 转换](../compiler/fir/LowerJsMembers.kt)把成员访问改写为 JS 操作。[编译驱动](../src/kotlin.ts)只进行一次前端编译。再次导出时，引用表记录依赖模块、标识和摘要。

可以直接检查任意一个安装好的业务包。

```sh
unzip -p node_modules/@kjs-example/records/dist/records.klib default/manifest
unzip -p node_modules/@kjs-example/records/dist/records.klib default/resources/kjs/projections.json
```

## 验证方式和边界

在本机 macOS arm64、Node 23.11、Kotlin 2.5.0、TypeScript 6.0.3 和 IDEA 2026.3 上，从独立消费端 `release/klib-starter.tar.gz`解压后运行 `npm ci` 和 `npm run demo`。仅复用已下载的 JRE 和基础工具链文件，重新生成标记库与编译器插件。移开两个业务包的 JS 文件和消费端安装目录下全部 560 份 `.d.ts`、`.d.mts` 和 `.d.cts` 后强制重编译，结果仍为 `Ada/4 KJS/7`。文件数量随安装版本和平台而异。

| 检查 | 实测 |
| --- | --- |
| Kotlin/JS 类路径 | `kotlin-stdlib-js-2.5.0.klib`、`dev.kjs.runtime.klib`、`records.klib`、`lookup.klib` |
| 投影调用 | 6 次 JVM 求值，其中 `record` 1 次、`field` 4 次、`describe` 1 次。另有 6 次缓存命中，0 次 TS 调用查询 |
| 声明 | 两个上游各有两条结构记录。消费端仅推导外层结构。所有 KLIB 均无 `Shape_…` 接口 |
| IDEA 无声明文件导入 | 18 个补全位置，覆盖点号、内联包装、泛型、期望键、可空调用和未保存的键变化。结构赋值检查、只读、可空及错误键诊断均通过 |
| Kotlin 2.4.21 | 独立环境二次构建命中缓存。修改上游公开字段类型后，下游重新检查。显式禁用插件时保留动态访问能力 |

- [打包脚本](../scripts/klib.mjs) 分别在临时目录安装工具、启动编译器并运行 `npm pack`，检查两个归档的文件列表。每个生产目录都会在构建消费端前删除。
- [集成测试](../integration/klib.test.mjs) 在另一目录 `npm ci` 后用新 Node 和 JVM 编译。检查只有一个新的外层类型、二次缓存命中、JS 运行结果及负例。另一轮取出临时快照并彻底停止推断服务，再启动 JVM 编译和运行 JS。再导出测试验证第三个环境只使用依赖 KLIB。
- [IDEA 测试](../idea/test/ShelfStarter.kt) 使用真实 IDEA 2026.3、K2 分析和补全服务，禁用 Gradle，从全新消费端导入。用未保存的编辑检查普通点号、嵌套、泛型返回值及期望键提示。验证 `email`、错误键、错误读写、只读字段和可空值的诊断。编辑过程中复用原会话。
- [索引测试](../test/klib.test.mjs) 覆盖重定位、损坏、缺少资源、版本与摘要冲突、错误引用及原始 IR 内容保持不变。

在仅启用 `kotlin` 的生产模块里，简单泛型和注解别名也会启用 FIR。声明本身用到 TS 标准库别名或元组数组时，生产模块应选用 `es` 等相应平台。已解析的规则可以连同所用的定义一起传递。

可恢复的结构与需要原 TS 声明的部分分开处理。例如，含有自身引用和 TS 方法的 `state` 仍可正常生成 JS，`field(state.child, "name")` 仍可推断成 `String`。生产端已有完整方法签名时，`state.greet("hi")` 可在纯 KLIB 消费端检查。仅有参数数量而没有完整签名时，编译器仍会报告缺失的方法，避免查询失效的生产端接收者。

读取器兼容原版 v1 索引。已验证仅升级 kjs、保留旧版两个业务包的消费场景。新 KLIB 的结构成员依赖 FIR 插件。若显式设置 `compilerPlugins: []`，需要手动使用 `asDynamic()` 或提供自己的静态声明。普通 KLIB 不受影响。[跨包验证](../integration/named-klib.test.mjs)覆盖递归访问、字面量重载、不同 unique symbol 和泛型外部依赖。命名类型和品牌按声明身份复建。依赖原 TS Program 的私有规则仍会单独拒绝。类型表摘要与过期诊断见[跨模块说明](interop-round.md#klib-与公开类型)。
