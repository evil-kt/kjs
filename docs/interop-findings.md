# kjs 跨模块类型与 JavaScript 互操作排查

> 本文保留 `0.12.0-jso.1` 的实验基线。`0.15.0-projections.1` 已更新 JVM 求值和泛型回退，当前数据见[类型系统与实测](type-system.md)及 [Vue 逐项测量](../benchmarks/vue-types/README.md)。原跨进程实验已由 `0.16` 的 [KLIB 内嵌索引](klib-projections.md) 接替。

对应[当前规划](../ROADMAP.md)。基线为 kjs `0.12.0-jso.1`、Kotlin/JS `2.5.0`、TypeScript `6.0.3` 和 Vue `3.5.44`。字段命名与响应式对照另覆盖 Kotlin/JS `2.4.21`。KVUE `0.0.2` 和 ElTable 只作评估。跨进程声明方案在临时工具副本中验证，未修改正式编译器或 KVUE。

## 1. 跨模块有两处独立的阻塞

上游 `records` 和下游 `app` 都启用 `browser`、`ksp: []` 和 `compilerPlugins: ["kjs"]`。上游输出 KLIB，下游通过 `dependsOn: ["records"]` 引用它。两边使用[示例的 npm 依赖](../examples/kvue-jso/package.json)。将 [Jso.kt](../examples/kvue-jso/src/Jso.kt) 放到上游，并加入下面的函数。

```kotlin
package demo

fun preset() = jso("name" to "Ada", "meta" to jso("rank" to 3))
```

下游先直接调用工厂、读取已投影的返回值。

```kotlin
@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package client

import demo.jso
import demo.preset

@JsExport fun use(): String {
    val a = jso("sku" to "A")
    val b = preset()
    return a.sku + b.name + b.meta.rank.toString()
}
```

再单独加入需要第二次推断的调用。

```kotlin
fun again(): String {
    val nested = jso("profile" to preset())
    return nested.profile.name
}
```

| 情况 | 实测结果 |
| --- | --- |
| 普通 Kotlin 函数跨两个启用投影的 `kotlin + es` 模块，未使用签名 | 链接成功，Node 输出 `hi` |
| 上游有 `@JsSignature`，下游只有 `use()` | Kotlin 前端通过，链接时报 `IrClassSymbolImpl is already bound`，指出 `dev.kjs/JsSignature` |
| 临时只从下游编译输入移除重复的 `JsSignature.kt`，保留上游声明和两端推断 | `use()` 成功运行，输出 `AAda3` |
| 增加 `again()`，无论是否移除重复标记 | Kotlin 前端报 `Unsupported Kotlin argument type: Shape_…`，无法继续取得 `profile` |

[编译输入生成](../tool/compile.mjs)会向符合条件的环境分别加入[同名标记](../tool/JsSignature.kt)。只保留一份标记能解决这个例子的链接问题。后一个错误发生在另一条路径上。[FIR 参数编码](../compiler/fir/Inference.kt)将已投影对象发送成结构名，[TS 推断服务](../tool/infer.mjs)从当前实例的 `rows` 查找字段。上游的接口对 Kotlin 已可见，下游推断服务仍缺少对应记录。

**公共标记需要唯一的定义来源，跨模块传递的对象需要可恢复的结构描述。** 还要处理两个模块碰巧生成同一结构名的情况。上述临时对照没有改变仓库里的构建行为。

### 跨进程声明实验

在临时工具副本中，用通用的 `record` 工厂模拟字面量键值映射。上游和下游分属两个 Node 进程。标记声明只编译进上游一次。

1. 上游编译 `fun preset() = record("name" to "Ada", "meta" to record("rank" to 3))`。在生成 Kotlin external 接口的同时，将已推断的嵌套记录写入 `records.d.ts`。
2. 删除上游源码和工作目录。下游工程只保留 `Use.kt`、`records.klib` 和 `records.d.ts`。Kotlin 从 KLIB 读取函数签名与 external 接口。TS 服务从声明读取对应类型，不再要求上游曾在本进程填充 `rows`。
3. 下游只为新创建的外层记录生成一个 Kotlin 接口。下面的函数在 Node 中返回 `Ada/4`。赋值经过嵌套字段，结果从原对象读回。

```kotlin
@JsExport
fun run(): String {
    val p = preset()
    val nested = record("profile" to p)
    val n: Int = nested.profile.meta.rank
    nested.profile.meta.rank = n + 1
    return nested.profile.name + "/" + p.meta.rank
}
```

下面是这次生成的内部声明。为保留 Kotlin 的 `Int`，实验使用了数值类型标记。

```ts
type __KjsInt = number & { readonly __int: unique symbol }
export type Shape_cd51b30206f8bd8746210362 = { "rank": __KjsInt }
export type Shape_659430f654f25238758c4313 = { "meta": { "rank": __KjsInt }; "name": string }
```

**复用的范围是上游已经确定的类型。** 下游装入声明后，把 `preset()` 的结果作为该类型交给 TS。新调用 `record("profile" to p)` 的外层仍由泛型签名计算。声明传递的是类型定义，下游程序自行建立对应的 TS 类型对象。[TypeScript 声明文件](https://www.typescriptlang.org/tsconfig/declaration.html) 和[泛型函数](https://www.typescriptlang.org/docs/handbook/2/generics.html)分别描述这两种用途。

这个实验覆盖了具体的可写嵌套记录。完整方案还要解决跨包的类型标识、只读字段、递归与外部引用、重载、声明缺失和增量失效。不要把上面的内部编号或数值标记直接当作面向 JS 用户的公开 API。

## 2. 数组能携带行类型，显式擦除和异形数据会中断传递

使用 [jso 的实际映射签名](../examples/kvue-jso/src/Jso.kt)，两行的属性次序相反。

```kotlin
val a = jso("name" to "Ada", "stats" to jso("count" to 1))
val b = jso("stats" to jso("count" to 2), "name" to "Bob")
val rows = arrayOf(a, b)
val label: String = rows[0].name
val count: Int = rows[1].stats.count
val names: List<String> = arrayListOf(a, b).map { it.name }
rows[0].stats.count = 42
```

这段代码可以编译，运行时 `a.stats.count` 同步变为 `42`。接下来分别改变容器和行结构。

| 表达式或边界 | 实测结果 |
| --- | --- |
| `arrayOf<Any>(a)[0].name` | 接收者变成 `Any`，字段无法解析 |
| `arrayOf(jso("name" to "Ada", "extra" to true), jso("name" to "Bob"))[0].name` | 两个不同的投影接口合并为 `Any`，公共字段也丢失 |
| `fun take(xs: Array<Any>)`，调用 `take(arrayOf(a))` | 直接表达式可由期望类型推断，参数内部没有行字段 |
| `val rows = arrayOf(a)`，随后 `take(rows)` | 已确定的 `Array<Shape_…>` 与 `Array<Any>` 不匹配 |
| 参数改成 `Array<out Any>` | 可以只读地接收数组，读取元素仍只得到 `Any` |
| 参数改成 `Array<out T>` 并把 `T` 传给插槽 | 同形行的字段、嵌套成员和写入类型可以保留 |

## 3. JS 能否读取，以及 Vue 能否观察写入

在相同 Kotlin/JS 编译选项下，对比公开的 `data class Row(val name: String, var count: Int)` 与加了 `@JsExport` 的同形类。由 Node 读取产物。

| 输入 | `Array.isArray` | JS 可见行字段 |
| --- | --- | --- |
| `arrayListOf(jso(...))` | false | 直接按 JS 下标读取第一行得到 `undefined` |
| 普通 data class 的列表调用 `toTypedArray()` | true | 此次产物中是 `name_1`、`count_1`，`row.name` 为 `undefined` |
| `arrayOf(已导出的行)` | true | `name`、`count` |
| `arrayOf(jso(...))` | true | `name`、`count` |
| 已导出行的 ArrayList 调用 `asJsArrayView()` | true | `name`、`count`。本次重复取视图得到同一数组，行对象也保持引用 |

`asJsArrayView()` 在本版本需要 `ExperimentalJsCollectionsApi`。其 Kotlin 静态类型为 `JsArray<T>`，不能直接传到要求 `Array<out T>` 的函数。它适合作为单独的适配入口，尚不能替代所有数组参数。上表中的编译器内部字段名和视图身份只描述本次产物。

另一个独立观察是 `mutableMapOf("x" to 1)` 返回给同一 Node 进程后，`value instanceof Map` 为 `false`。Map 原生化仍需单独处理，表格行对象不依赖这一改动。

### 属性命名与模块导出

对比三个类。通过独立的导出函数把实例交给 JS，再检查字段和模块命名空间。

```kotlin
data class Raw(val name: String, var count: Int)
data class Named(@JsName("name") val name: String, @JsName("count") var count: Int)
@JsExport data class Visible(val name: String, var count: Int)
```

| Kotlin 2.4.21 和 2.5.0 结果一致 | `row.name` | `Object.keys` 与 JSON 中的字段 | 模块导出类构造器 |
| --- | --- | --- | --- |
| `Raw` | `undefined` | `name_1`、`count_1` | 否 |
| `Named` | `"Ada"` | `name`、`count` | 否 |
| `Visible` | `"Ada"` | `name`、`count` | 是 |

在 2.5.0 下另做了文件级实验。`@file:JsExport` 同时暴露了公共类和一个仅打算在应用内使用的公共函数。包含 `find(Int)`、`find(String)` 的类遇到 JS 名称冲突。导出的 `MutableList<Row>` 声明为 `KtMutableList<Row>`，实际值未通过 `Array.isArray`。导出类仍保留原型和 Kotlin 生成的方法。

因此建议先在 kjs 的本地类上验证公开属性的默认命名策略。只有需要从 JS 导入类或函数时，才额外考虑导出规则。参见 Kotlin 的 [JsName](https://kotlinlang.org/docs/js-to-kotlin-interop.html#jsname-annotation) 和 [JsExport](https://kotlinlang.org/api/core/kotlin-stdlib/kotlin.js/-js-export/)。

### 同路径响应式对照

此前把 Kotlin 写原对象与 JS 写代理放在一起，混入了访问路径的差异。现改为从全新数组开始，每组都用 Vue 3.5.44 的 `ref(raw)`，用 `watchEffect` 同步读取长度、首行名称及计数，排除初始化。JS 组使用对象字面量，Kotlin 组使用导出类和 `Array<Row>`。两个编译器版本的结果一致。

| 输入和操作 | JS 额外触发次数 | Kotlin 额外触发次数 |
| --- | ---: | ---: |
| `raw[0].count = 7` | 0 | 0 |
| `r.value[0].count = 7` | 1 | 1 |
| `raw.push(row)` | 0 | 0 |
| `r.value.push(row)` | 1 | 1 |
| `r.value[0] = row` | 1 | 1 |
| `r.value = newRows` | 1 | 1 |

两组最终读到的值相同。字段写入、替换元素与替换 `value` 使用静态类型，Kotlin 的 `push` 通过 `dynamic` 调用 JS 方法。另用相同的 `asJsArrayView()` 输入复查原值与代理的字段写入、追加行为，结果也一致。此处没有证明普通 `ArrayList.add` 在所有代理路径上都等价。

按 [Vue 的代理语义](https://vuejs.org/guide/essentials/reactivity-fundamentals.html#reactive-proxy-vs-original-1)，绕过代理的原值写入不触发更新，符合 JS 基线。**这六组没有发现需要 kjs 补偿的通知差异。** 后续只追查同等 JS 操作能触发、Kotlin 操作却不能触发的情形。编译时被迫使用 `dynamic` 或转换容器另记为互操作问题。

## 4. 表格和列之间的类型关系

KVUE 仓库的 `examples/element-plus-demo/src/jsMain/kotlin/demo/Playground.kt` 当前使用 `arrayOf<Any>(jso(...))`，插槽中还要转换字段类型。对照其 Element Plus 2.14.7 导入产物，`ElTable.data` 是 `Array<Any>`，`rowKey` 是 `Any`，`ElTableColumn.prop` 是 `String`，默认插槽 `row` 是 `dynamic`。KVUE 的 `docs/slots.md` 也记录了独立父子组件之间的限制。

在临时工程中只用以下泛型关系模拟表格与列，未加载 Element Plus。

```kotlin
class Cell<T>(val row: T)
class Columns<T>(private val first: T) {
    fun column(slot: Cell<T>.() -> Unit) = Cell(first).slot()
}
fun <T> table(data: Array<out T>, body: Columns<T>.() -> Unit) =
    Columns(data.first()).body()
```

外层行有 `name`、`stats.count`，内层行只有 `sku`。两层读取和写回通过，运行输出为 `Ada42/2`。故意访问外层的 `row.email` 或内层的 `row.name` 时，K2 在相应位置报告未解析引用。说明只要调用契约保留了 `T`，已有投影就能沿泛型作用域传播。现有声明中的 `dynamic` 仍然会丢失关联。上述结论用于界定静态能力，当前工作聚焦 kjs 的 JS 输出，不安排改造 KVUE 组件或生成器。

## 5. 经 TypeScript 调用后的信息损失

直接调用 [createInference](../tool/infer.mjs) 和现有 `jso` 签名，记录投影结果。这组结果属于 TS 服务层，未逐项在编辑器中重现。

- 可写的 `{ name: String, id: Int }` 经过 `echo<T>(arg: T): T` 后，两个类型保留，字段从 `var` 变为 `val`。当前实现把字段写权限和调用是否带签名绑定在一起。
- `vue.ref("abc")` 的 `value` 被投影成只读属性。给 `vue.computed` 传入返回字符串的函数类型时，推断服务因返回对象上的 `fn` 方法不满足固定参数数量的要求而拒绝整个结果。
- 值为 `null`、键为 `"data-id"`、运行时键、类型不一致的重复键、内联对象数组，均遇到投影限制。其中内联数组在当前参数编码下变成只读元组。不能把这个现象推广到所有数组，第二节的 Kotlin 数组可以正常工作。
- [profile](../examples/kvue-jso/src/Profile.kt) 显式返回 `dynamic`，当前输出的 `objects.d.mts` 中返回类型为 `any`。若需要 TS 使用者获得完整结构，要单独设计公开返回类型的表达方式。

## 6. 推断开销

使用 TS 6.0.3、Kotlin 2.5.0 及 [query 示例](../experiments/query/db.ts) 的声明和 Vue 类型做了一次本机微基准。JVM 侧向现有 [Inference.resolve](../compiler/fir/Inference.kt) 提交 FIR 字面量。预热后，160 个不同的 `signals` 调用中，未命中时端到端中位数约为 9.43 ms。换 JVM 客户端复用 Node 缓存时约为 0.126 ms，JVM 本地命中时低于 0.001 ms。这些数值只覆盖查询路径，未计入完整 IDEA 补全和构建。

在临时副本中另外比较了 160 个相互独立的新调用。每批 16 个调用共享一次虚拟文件更新，下面是 Node 侧总耗时。两种负载的投影结果分别与原路径一致。

| 负载 | 现有逐次推断 | 复用未修改文件的快照 | 复用快照并按 16 个一批求解 |
| --- | ---: | ---: | ---: |
| `signals` 的 160 个不同键 | 1408 ms | 344 ms | 36 ms |
| `jso` 保持键与字段类型，改变字符串值 | 1606 ms | 439 ms | 64 ms |

上表保留早期实验结果。SVC-01 已在正式实现中按版本复用 `ScriptSnapshot`。后来的 `0.30.0-live.1` 已经在同一次服务内缓存静态文件，因此实际收益要看[相邻版本对照](../benchmarks/ts-snapshots/README.md)。SVC-02 的批量求解仍待实现，存在数据依赖的嵌套调用及 Lambda 推断需要分层处理。详见[编译服务任务](../TODO.md#8-编译服务与增量编译)。

下一步的先后顺序与待定语义见[路线图](../ROADMAP.md)，可逐项跟踪的工作见[完整 TODO](../TODO.md)。
