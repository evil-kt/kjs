# FIR 结构类型实验

这个独立实验测量两件事。能否让 Kotlin 泛型保留 TS 结构，并用结构检查传参、赋值与成员访问？为了去掉每个结构对应的 `Shape_…` 接口，要改动 K2 的哪些部分？

**正式版默认使用 `dev.kjs.jsinfer`。** [TsType](../../compiler/fir/TypeModel.kt) 表示类型树。[TsView](../../compiler/fir/TsView.kt) 通过当前环境的行标识保留完整记录、可写性、联合分支和延迟成员。类型表仍有内部键，Kotlin 端不再为每一个键生成接口。测试解压 KLIB，检查没有生成 `Shape_…` 或 `Deferred_…` 类。可达结构经 `@JsView` 和 KLIB v2 索引传递。见 [IDEA 和双包示例](idea/README.md)。

## 运行

在仓库根目录执行。使用 kjs 已锁定的 Kotlin/JS 编译器和 JRE。首次使用需要准备依赖。

```sh
npm run build:cli
node experiments/fir-types/run.mjs
node experiments/fir-types/run.mjs --matrix
KOTLIN=2.4.21 node experiments/fir-types/run.mjs --matrix
npm run test:idea:fir-klib
npm run idea:fir-klib
```

[脚本](run.mjs)直接调用正式插件。它用 TS 6 预处理 [Fixture.kt](Fixture.kt) 的签名及 `@JsView` 期望类型。下游使用标准库、公共标记和上游 KLIB，快照只加载该 KLIB 的声明。没有 TS 查询服务。

[正式覆盖层](../../compiler/overlay/Overlay.kt)在临时目录写出三个 K2 类的副本。仅 `--matrix` 模式使用对照用的 [额外补丁](Overlay.kt) 和临时插件，逐项禁用功能或探测未覆盖的 Cone 类型分支。每个预期失败都会核对诊断或具体异常位置。每轮保留 `results.json`、输出文件和必要的 `diagnostics.txt`。

## 共享类型路径

| 步骤 | 位置 | 观察结果 |
| --- | --- | --- |
| 结构传递 | [TsView](../../compiler/fir/TsView.kt) 的 `keepInInferredDeclarationType`、`implementsEquality` 和 `union` | `identity(user())`、`listOf(user())[0]` 保留嵌套字段。`choose<T>` 和 `if` 合并两种对象后只暴露共同字段 |
| 结构兼容 | `TypeCheckerState.customIsSubtypeOf`，位于 Kotlin 共享类型检查器 | 仅对带结构要求的 `jsinfer` 检查，已知不兼容时返回 `false`，其他情况继续交给原检查器。关闭后，[四处](Bad.kt)字段缺失或类型错误的初始化、赋值和传参被接受 |
| 成员作用域 | `ScopeUtilsKt.classScope`，位于 FIR | [RowScope](../../compiler/fir/TsView.kt) 按接收者结构延迟创建 `FirPropertySymbol`，同时保留原作用域。关掉后连有效的 `name`、`meta` 也无法解析 |
| 可空合并 | `ConeInferenceContext.unionTypeAttributes`，位于 FIR | 仅在包含底类型且其余分支都有结构证据时保留字段。关掉后 [安全调用](Nullable.kt) `u?.name` 会丢字段。开启后 `u.name` 在判空前报错，判空后可以读 `u.meta.rank` |
| 属性读写 | [Lowering.kt](../../compiler/fir/LowerJsMembers.kt)，已有 IR 插件接口 | 把临时属性访问变成 JS 成员读写。关掉后可编译，但执行 JS 会因临时 getter 没有实体而抛出 `IrLinkageError` |
| 跨 KLIB | [JsTypeAttributes](../../compiler/fir/TsView.kt) 和 [KlibIndex](../../compiler/fir/KlibIndex.kt) | 通过类型注解关联索引，关闭时只剩 `jsinfer`。开启后 [新模块](Downstream.kt)可读写嵌套 `Int` 并输出 `Ada/4` |

[主程序](Good.kt) 会用两个分支分别得到 `Ada/Ada/Ada/Ada/4` 和 `Bob/Bob/Ada/Ada/4`。同名字段在不同对象上分别为 `String` 和 `Int`。[负例](Bad.kt) 检查结构和成员诊断，[边界样例](Limits.kt) 覆盖只读字段、约束、可空性与列表。

这里的三个修改点是对这组样例实测可行的范围。原生 Kotlin 泛型约束仍由 K2 建立和求解。类型属性随类型传播，额外的结构判断可以拒绝不兼容的两个已知记录。实验没有把任意 TS 条件类型、类型变量与 Kotlin 约束系统统一起来。

## 真正增加 Cone 类型的代价

[Native.kt](Native.kt) 仅在 `--matrix` 下编译。为了观察向密封层次加入新分支后的行为，隔离编译时显式抑制跨模块继承诊断。正式插件没有此扩展契约。成功构造对象也不能让编译器中已有的分支自动认识它。

| 类型方案 | 实测经过的额外边界 |
| --- | --- |
| `ConeTsType : ConeSimpleKotlinType` | `TypeUtilsKt.withAttributes` 缺少分支。补上后到达 `ConeTypeUtilsKt.getConstructor`。临时借用共享类型的构造器后，继续在 `AbstractConeSubstitutor.substituteRecursive` 失败。该路线没有跑通 |
| `ConeTsClass : ConeClassLikeType` | 补上 `withAttributes` 后基础 JS 正例可运行。引入可空值又需要 `withNullability`。补上后 2.5.0 在接收者诊断 `ResolveUtilsKt.simplifyForReceiverInfo` 失败，2.4.21 在同一用例中进入普通诊断 |

[静态扫描](Survey.kt) 只筛选 FIR 包内同时检查至少两种 Cone 类型、并含 `NoWhenBranchMatchedException` 构造指令的方法。2.5.0 得到 50 个类的 84 个候选方法，2.4.21 得到 33 个类的 60 个候选方法。详见每次 `--matrix` 生成的 `review.tsv`。这些数字用于安排代码审查，不能直接估算补丁数量。部分匹配涉及更窄的类型层次，另有直接返回默认结果的分支不会被选中。

## 正式接入还要解决什么

- **重载与 ABI。** [重载对照](Overloads.kt)给两个函数设置了不同的 `@JsName`，两者的参数在 Kotlin IR 中仍然都是 `dev.kjs.jsinfer`，会出现签名冲突。
- **公开 TS 声明。** [导出示例](Export.kt) 的 JS 值可用，原生声明生成器只输出 `expose(): jsinfer`。kjs 的 [KL-06](../../docs/typescript-exports.md) 通过 FIR 保留的 `TsType` 还原 `{ meta: { rank: number }, name: string }`。两版 Kotlin 的对照都检查这个差异。
- **诊断。** K2 能拒绝结构不匹配，部分诊断只显示期望与实际都是 `jsinfer`。需要展示缺失字段和属性路径。
- **KLIB 与语义。** 新版保留表版本、结构引用和泛型规则。依赖外部 TS 声明的复杂方法、品牌和完整递归身份仍有限制。Vue 的 136 个代表调用另有[逐项对照](../../benchmarks/vue-types/README.md)。
- **IDEA。** [隔离沙箱](idea/README.md)已验证 IDEA 2026.3 的类加载、二进制注解恢复、接收者作用域、未保存编辑和检查。长期运行、多工程并发、工程切换、依赖热替换、IDE 升级及插件动态卸载仍需单独验证。
