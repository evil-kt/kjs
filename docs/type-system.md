# TypeScript 类型系统、JVM 本地求值与回退

命名类型、JS 类、构造器和 KLIB 泛型应用见[导入类型与绑定](named-types.md)。[BookStore 示例](../examples/native-store)可运行验证 Kotlin 数组列表与 TS 结构的读写。

kjs `0.18.0-dts.1` 的实现记录。对应 [TODO 第一节](../TODO.md#1-typescript-类型系统)。使用 TypeScript 6.0.3、Kotlin 2.5.0 与 2.4.21。IDEA 测试使用 2026.3。可直接运行[独立示例](../examples/type-system/README.md)。

## 当前选择

**把依赖具体实参、可以有限展开的计算放在 JVM。** TS 6 负责加载和验证声明、解析符号、预先计算固定结果，并在需要时判断复杂调用。K2 负责原生 Kotlin 的重载、运算符、Lambda、赋值和成员解析。IR 在这些检查完成后才处理用于投影的临时类型。

**先确定简单泛型，再按成员回退。** 旧版会因为一个未展开的条件分支、一个无关属性或一个候选重载，把整个调用交给 TS。现在能够确定的实参、返回值和读写权限会保留在 JVM。只有影响当前判断的未决问题才需要回退。求值器没有按 Vue 的包名或函数名分支。

例如 [Views.kt](../examples/type-system/src/Views.kt) 中 `computed { deep.count * 2 }` 的返回类型既有 `value` 又有 `effect`。JVM 能证明前者是只读 `Int`，补全时可以直接列出两个名字。访问 `effect` 时才用公开的类型名和原来的类型实参向 TS 查询。即使一个字段的类型已经求出，但 Kotlin 无法表示它，同级的简单字段仍然能继续使用。

## 从调用到结果

1. [模块入口](../tool/api.mjs)读取本地 TS、带 JSDoc 的 JS 和配置的 npm 导出，生成 Kotlin 外部函数头。双向引用仍使用隔离的声明提取和链接后的最终检查。
2. [TS 6 声明预处理](../tool/type-ir.mjs)在当前环境解析别名、声明位置、约束、参数、返回类型和方法。闭合的单一签名可以带固定返回值。泛型或尚未支持的计算保留为 `kjs-ts-3` 类型表达式和符号引用。未覆盖的节点会记录原因。递归声明通过引用连接。
3. [工作线程](../tool/service.mjs)在工程私有临时目录写入带版本和 SHA-256 摘要的声明快照。每个环境有独立的快照和连接。`@JsSignature` 的直接字符串可提前预热。是否应用签名由 K2 解析后的声明、注解常量和 `jsinfer` 返回标记决定。别名、表达式常量和未保存的签名可以在首次遇到时请求一次预处理。
4. [FIR 调用细化](../compiler/fir/QueryRegistrar.kt)构造[调用描述](../compiler/fir/TypeModel.kt)，包含环境、声明、参数、显式签名类型实参和源码范围。位置用于诊断，缓存按语义输入复用。调用和诊断共享 [Inference](../compiler/fir/Inference.kt) 的 512 项精确缓存，FIR 类符号只属于自己的 Session。
5. [候选选择](../compiler/fir/TypeCalls.kt)结合[泛型和声明引用](../compiler/fir/GenericTypes.kt)与[类型运算](../compiler/fir/TypeOperations.kt)检查参数。优先验证明确的包装、函数和数组模式，按声明顺序排除可以证明被覆盖的宽泛对象重载。仍有歧义、无法排除候选或超出预算时返回 `Unsupported`。明确失败返回 `Invalid`。泛型回调先推输入，只改当前候选。K2 解出 Lambda 返回类型后再计算调用结果。
6. 本地结果和 [TS Checker 结果](../tool/type-wire.mjs)进入[同一投影表](../compiler/fir/TypeProjection.kt)。[FIR 映射](../compiler/fir/FirTsTypes.kt)把结构映射到单个 `dev.kjs.jsinfer`。其 [TsView](../compiler/fir/TsView.kt) 属性保存当前表与行标识。普通泛型传播该属性，按接收者创建属性和方法符号。求值器保留延迟字段、读写类型和泛型证据，调用类型无需先展开所有成员。
7. [IR 转换](../compiler/fir/LowerJsMembers.kt)将合成成员读写、调用、展开参数和下标操作改写成 JS 操作。K2JS 只需一轮前端。可达结构通过类型注解及 [KLIB 索引](klib-projections.md)传递。显式 `dynamic` 继续使用动态语义。

### TypeScript 文件版本

[ScriptSnapshots](../tool/snapshots.mjs) 为 TS 6 保存文件文本和版本。虚拟调用文件属于当前检查器，只为变动的部分提供 UTF-16 范围。用户源码、声明、依赖、生成的入口、配置和锁文件按文件种类、路径和内容区分。新一轮读取会比较实际文本。同一字节数和修改时间的内容替换也能被识别。

同一个 [Vite 开发会话](../tool/incremental.mjs)替换编译器时保留推断工作线程。新旧检查器各自持有独立的 TS Program、推断缓存、连接和 JVM 声明快照。相同文本可以复用同一个 `ScriptSnapshot`。新一轮失败时保留旧版本和最后成功的 JS，成功后释放过期文件。声明、编译选项和锁文件变化仍会重新建立对应的语义上下文。实现体改动且导出不变时可以跳过 Kotlin 编译。

文件快照只在所属服务的生命周期内复用。重启、IDEA 重新导入或单独运行下一次 CLI 都会建立新服务。IDEA 引用索引另行维护未保存的文档版本。[测量记录](../benchmarks/ts-snapshots/README.md)分别统计了文本复用和逐调用时间。请求合并仍在后续计划中。

### 快照如何减少逐调用查询

[声明预处理](../tool/declaration-facts.mjs)只读取当前 TS Program 的声明。每个签名可以带有预先投影的返回值、无法投影的原因、实参约束和来源编号。[参数检查](../compiler/fir/ArgumentChecks.kt)在 JVM 中按需读取这些条件。编号只在当前快照有效。两份声明产生相同的可见字段时，仍需保留其独立身份。

- **联合与重载。** 已命中一个无未决变量的联合分支时可以结束检查。若全部重载共享同一闭合返回类型，没有待推断的回调输入，并且能验证至少一个非泛型签名，就能直接使用该结果。无参形式只剩一个签名时使用该签名的返回地址。只有默认泛型且没有值参数的单一签名，在初始化阶段通过一个虚拟文件批量求值。
- **有限对象。** 向开放类型传入已知字段时，检查实际出现的键、必填项和索引限制。不能按简单标量验证的具名键仍保留在声明中。宽索引不能覆盖这些键原来的类型。对于直接同态映射以及受限的键集合交叉映射，可以从普通可写记录反向推断。只读、可选或其他无法证明的情形继续走完整路径。
- **上游实例。** 来源和值参数引用相同声明时可直接核对。需要跨不同泛型传递时，已知的标量直接绑定。复杂实参保留来源、声明名和参数位置。实际查询方法时，TS 用这些信息恢复类型。例如 `RendererOptions<Node, Element>` 的第二个类型实参传到 `Renderer<Element>`，`render` 仍会拒绝布尔值。
- **已知投影失败。** 若一个闭合返回类型无法映射到当前 Kotlin 视图，先完成参数检查。只有 JVM 也无法给出可用结果时才复用该诊断。trace 的 `projection` 表示这类错误，不计入离线通过数。不能用结果固定来放行错误参数。

本轮原型的正式实现不加载上轮实验代码。原来的 42 个离线证明和 73 个反例由 [Vue 验证入口](../benchmarks/vue-types/verify.mjs) 在正式插件上复跑。历史实验继续使用 0.14 的归档包。

### 可调用对象与下标

当 TS 接口既有调用签名又有字段时，FIR 为同一个投影生成 `operator fun invoke` 和具名属性。纯函数仍使用普通 Kotlin 函数类型。[Signals.kt](../examples/type-system/src/Signals.kt) 中可直接写 `runner()`、`stop(runner)`。JS 对象和函数保持原引用，`runner.effect` 的详细成员可以延迟到首次读取。

字符串索引投影为 `get`，可写时也提供 `set`。已知字符串字面量键优先采用具名字段的读写类型。无对应字段时使用索引签名。`noUncheckedIndexedAccess` 开启后，普通索引读取增加 undefined，写入仍检查声明的元素类型。普通 TS 字符串下标在这个原型里要求 Kotlin String 键。

JS 调用和方括号访问直接由 IR 生成。FIR 负责可选参数和字面量约束，IR 将 Kotlin vararg 与 spread 展开为 JS 实参。合成成员无需在 KLIB 中拥有 getter、setter 或方法实体。

### 哪些信息必须保留

| 声明或输入 | 处理方式 |
| --- | --- |
| `T \| Box<T>` | 如果实参已经带有原声明或其基类的类型实参，就复用它们。普通对象可以参与字段推断，最终仍须验证所有必需的唯一符号属性。仅凭同名字段不能认定包装身份 |
| `T extends … ? X : Y` | 只求选中的分支。TS 在预处理时记录某些不透明类型的必要成员。缺少必要成员可以排除分支，拥有这些名字不足以选择肯定分支 |
| `get value(): T` 和 `set value(v: S)` | 独立投影两个类型。若 `S` 是联合，逐个校验允许的写入类型。已验证 `ref({n: ref(1)})` 读到数值，可以写回带 ref 的对象或已解包对象 |
| `watch({ source() }) { next, old -> … }` | 第一个 Lambda 在 K2 的返回类型变量可以作为第二个 Lambda 的入参。默认旧值与新值同型。单来源内联 `immediate = true` 时旧值可以是 `undefined` |
| 内联选项与已保存的变量 | 保留直接表达式的字符串、布尔和数字初值，用于选项约束。可变对象被保存后按拓宽后的字段检查，初值不再决定其当前类型。普通泛型容器里的两个同形对象可互换 |
| 有复杂成员的返回值 | 若能恢复公开声明，保留声明名及实参。单个公开泛型签名的匿名返回值可以用 `ReturnType<typeof fn<T>>` 恢复。方法或未知字段在使用时单独展开。只剩未决字段或没有可靠声明来源时仍会回退 |
| Kotlin 数据类 | 对本模块公开、非泛型、无自定义父类的顶层数据类，检查标量、可空类型、数组及嵌套数据类。只有同态映射不改变这些字段类型时才保留 Kotlin 类。检查有深度和字段上限，循环结构会退出。没有据此构造 JS 字段名或改变生成的 JS 类 |

## 配置与故障

```json
{
  "platform": "browser",
  "typescript": {
    "api": "src/api.ts",
    "npm": { "vue": ["ref", "computed", "watch", "unref", "reactive", "shallowReactive", "effect", "stop"] },
    "fallback": "typescript"
  }
}
```

`typescript.fallback` 按 `kotlin.json` 环境配置，可继承和覆盖。`kjs env` 可以查看生效值。IDEA 保存配置后会刷新环境和诊断。三个模式都使用 TS 6 做声明预处理。

| 模式 | JVM 无法确定时 | 适合用途 |
| --- | --- | --- |
| `typescript`，默认 | 经私有 Unix 套接字调用常驻 TS 6 Language Service。虚拟表达式只做类型检查。可以把 JVM 的结构带回 Checker | 日常使用，尤其是 Vue 这类有大量条件类型的库 |
| `error` | 在调用、参数或真正需要展开的成员上报告原因和位置 | 检查哪些操作仍依赖 TS 求解 |
| `dynamic` | 对无法求解的部分采用 `dynamic`。若无法判断整个调用，返回值也会变成 `dynamic` | 已知需要动态访问的环境。会失去相应静态检查 |

`Invalid` 始终报错，包括明确错误的键、参数、注解声明和不匹配的重载。TS 已经给出的错误不会再次转为 `dynamic`。快照损坏、协议错误、工作线程不可用和超时会单独报告。取消由 IDE 或调用线程传播。失败不会进入成功结果缓存。[传输层](../compiler/fir/TypeTransport.kt)默认限制单次往返 2 秒，请求 64 KiB，响应 256 KiB。

严格模式也会运行 TS 6 声明预处理。它禁用的是逐调用求解和待定成员的查询。`kjs-ts-3` 与前两版快照不兼容，升级本地 npm 包时应同步更新 IDEA 插件，并重新同步工程。

## 已验证的类型边界

| 场景 | 行为 |
| --- | --- |
| 有限记录 | 类型替换、`keyof`、`T[K]`、`P[number]`、元组索引、映射、简单交叉类型和键重映射。`Pick`、`Record`、自定义签名和 `jso` 共用运算 |
| Kotlin 对象原样传递 | 当 TS 的自由类型参数原样返回时，`identity(item)` 和 `last(first, box)` 可以直接保留数据类和 `Box<Int>` 等原生 Kotlin 类型。缓存只保存参数位置，实际类型由当前调用恢复。`keyof`、字段读取等结构操作仍需另有 JS 类型契约 |
| 工具类型 | 支持常见的 `Omit`、`Readonly`、`Partial`、`Required`、`NonNullable`、`Extract`、`Exclude`、函数 `ReturnType` 与 `Parameters<T>[0]`。条件分发、数组元素与函数参数或返回值的 `infer`、有限模板和 ASCII 大小写运算有本地实现 |
| 读写 | `echo` 保留可写性。TS 访问器的读类型与写类型分别提取。单一写类型用于当前赋值的左值，联合写类型再由额外检查器校验。`ref.value` 可写，`computed.value` 只读 |
| 可空值 | 缺失属性、默认实参、`undefined` 和 `null` 分开处理。Kotlin 读取仍显示 `T?`，推断的局部变量可以携带 `undefined` 来源。启用 `exactOptionalPropertyTypes` 时，省略键与显式写入 `undefined` 也会区分。显式改写成普通 Kotlin 可空类型可能丢掉来源 |
| 其他标量 | 显式 TS `any` 对应 `dynamic`，`unknown` 对应 `Any?`，`never` 对应 `Nothing`。普通 JS `number` 对应 `Double`。Kotlin `Int` 通过泛型往返时保留其来源。Checker 探针使用临时数值枚举，避免给数字添加伪属性或让其满足 `extends object` |
| 对象构造 | [IDEA 期望键](../idea/src/ExpectedKeys.kt)根据外层已解析的 TS 或注解参数为内联 `"key" to value` 提供候选，剔除已填写项。漏填必填项、键名错误和类型错误尽量指向具体的键值对。结构兼容时允许额外字段 |
| 键和数组 | 静态 ASCII 标识符键可投影。重复映射键按联合计算。同型值可保留类型，冲突时不猜测最后写入值。已支持单一字符串索引，多个索引、复杂键重映射和不安全的成员名仍需回退。内联 `arrayOf` 可保留行类型。`Pair` 元组约定只用于带注解的适配函数，运行时结构由函数体负责 |
| 联合与收窄 | 异形记录只公开共同成员。写入必须对每个分支安全。传回泛型时保留记录联合的原始分支，支持 `matchEntry` 的 `Extract` 结果再经 Kotlin 判空收窄。仅比较 `entry.kind` 尚不会自动向 Kotlin 注入新的属性 |
| 大对象与递归 | 同一类型递归使用自身引用，嵌套对象可延迟展开。默认模式下超过 128 个成员先提供概要，再单独求具体字段。501 个候选的 IDEA 补全无需逐项请求。首次访问 `child469.id` 只取该成员和子对象。大型概要仍有 4096 项上限 |
| 库和运行时 | 真实 Vue 监听器验证了代理字段编辑与整行替换，`toRaw` 确认行的原引用。原有 [KVUE 示例](../examples/kvue-jso/src/Jso.kt)只作为消费方验证，KVUE 本身未改动 |

### Map 与 Set

TS 6 预处理时按符号来源识别标准库的 `Map`、`Set` 和对应的只读接口。用户声明的同名接口保留自己的成员。JVM 可以从集合中提取泛型实参、求值 `T extends ReadonlyMap<infer K, infer V>`，并在可变和只读重载之间选择。求值器可以证明同一类型构造器的 `keyof` 集合相同，因此能消去 `Omit<T, keyof Map<any, any>>` 中已知的全部键。不同原型之间的键关系仍可交给 TS。

当实参是 Kotlin 的普通 Map 或 Set 接口时，只有保留了存储来源的值才能直接传给原生参数。写入通道同时检查读类型和逆向写类型。类型过于复杂、无法安全放入 Kotlin 泛型位置时，支持延迟展开的字段仍保留 TS 接收者。详见[原生集合的传参规则](native-interop.md#可变性与类型检查)与[Vue 验证](../integration/native/VueCollections.kt)。

### 投影错误如何定位

CLI、IDEA 和 Vite 使用同一份 [K2 诊断渲染逻辑](../compiler/fir/ProjectionDiagnostics.kt)。在[示例](../integration/diagnostics/src/Use.kt)里加入下列语句即可复现。

```kotlin
user.address.postal.email
user.address.postal = peer.address.postal
```

第一行只标记 `email`，接收者显示为 `{ code: String, rank: Double }`，保留完整的 `user.address.postal.email` 路径。第二行会显示两端的实际字段。

```text
Assignment type mismatch: actual type is '{ active: Boolean, code: Double }', but '{ code: String, rank: Double }' was expected. [user.address.postal ← peer.address.postal]
```

命名类型优先显示声明名和类型实参。匿名结构每层最多预览六个字段，深层和递归成员用省略号收起。如果两端的摘要无法区分，会尝试从已解析字段找出一处差异，例如 `zip: expected String, actual Double`。延迟字段的语法摘要只用于说明，渲染错误不会为了补全摘要调用 TS。复杂表达式无法安全提取路径时保留原生诊断。普通 Kotlin 错误的文本与标记范围保持不变。

### 刻意保留的限制

- 求值器只决定可以证明的子集。递归条件、索引签名、复杂推断、类继承、声明合并和平台原型键常需 TS。JVM 运算限制为每条候选 8192 步、深度 64、映射键 256 个、模板组合 128 项。TS 仍无法生成安全 Kotlin 视图时会给出诊断。
- 结构视图只覆盖已支持的 TS 子集。异构标量联合、可变元组、混合可选及剩余参数、重载函数值和构造签名仍有限制。可调用对象支持 `invoke`，不会自动成为所有 Kotlin FunctionN 类型的子类型。
- `watch` 多来源已验证同型数组，句柄可直接调用，也有 `pause`、`resume` 和 `stop`。`ModelRef` 只投影具名部分，尚不支持元组解构。无初值的 `ref()` 采用 TS 默认的 `any`。SFC 编译宏只做类型分析。
- 仅包含构造签名的返回值仍不支持。具有可用静态属性的组件类型可以读取字段并作为参数继续传递，不提供 Kotlin `new` 语义。字符串索引和业务属性 get 或 set 重名时会保守回退。
- `jsinfer` 继续使用标记接口。当前不增加语言关键字、另一套 TS 类型语法或按包回退设置。现有注解已覆盖需要描述的适配函数。先让真实依赖暴露出环境级策略无法解决的冲突，再增加配置。
- 跨边界通过 [KLIB v2](klib-projections.md) 恢复类型。[公开 TS 声明](typescript-exports.md)已覆盖 ESM 顶层导出函数。相同 IR 签名的结构重载、类成员和未展开成员的深层差异仍有限制。详见 [FIR 对照](../experiments/fir-types/README.md)。

## 可复跑的验证

```sh
npm test
npm run test:types
npm run test:array
npm run test:collections
npm run test:idea:collections
npm run test:diagnostics
npm run test:idea:diagnostics
npm run test:snapshots
npm run test:fir-types
npm run test:fir
npm run test:klib
npm run test:dts
npm run test:idea:klib
npm run test:idea:types
npm run test:idea:jso
npm run test:idea:shelf
npm run test:idea:environments
npm run bench:types
npm run bench:types:build
npm run bench:coverage
npm run test:vue
```

[对照程序](../integration/TypeOracle.kt)把同一组已编码的调用交给真实 Kotlin 求值器和 TS 6 Checker。147 个定向用例包含 18 个错误。另将 [33 个声明](../integration/type-matrix.d.ts)与 20 种输入交叉组合。660 个组合里本地判定 539 个，其余 121 个保留回退。已判定的结果与 TS 一致，两组合计有 5 个错误在 Kotlin 侧进一步指向了字段。这里只比较已实现的类型视图和错误分类。测试还覆盖无监听进程、损坏快照恢复、服务超时与取消。

[真实工程测试](../integration/types.test.mjs) 验证单次 FIR、重新编译和强制 TS Checker 三条路径的 JS 行为、引用与声明。另检查公开结构写入 KLIB，CLI 和 IDEA 的回退配置同步生效。

[增量编译测试](../scripts/bench-hmr.mjs)在书架工程的临时副本中使用 `record`。只修改键名时，常驻 FIR 必须拒绝旧字段，保留上一版 JS。同步修改读取位置后，仅重编 `ShelfHeader.kt`，结果与独立编译对照。此时两次调用的 Kotlin 类型名都是 `jsinfer`，成员列表必须随具体结构变化。

[独立测试库](../integration/generics/models.ts)不导入 Vue。`Cell<T,W>`、`Memo<T>` 和 `Panel<T>` 覆盖符号键、继承、可写与只读属性、延迟字段和泛型接收者。读取 `panel(n).current` 时用本地的 `Int`，第一次使用 `format` 时才请求该方法。在另一个混合调用中，TS 可以接收由 JVM 投影的 `Ref<Int>` 和嵌套 `ComputedRef<String>`，并拒绝缺少品牌的仿造对象。

具体行为可在 [Vue.kt](../integration/generics/Vue.kt)、[Arrays.kt](../integration/generics/Arrays.kt) 和 [Bad.kt](../integration/generics/Bad.kt) 对照。测试覆盖同步回调、立即执行、停止监听、清理函数、包装复用、数据类嵌套数组和可写计算属性。IDEA 还会在 [Editor.kt](../integration/generics/Editor.kt) 里临时编辑代码，验证新旧值的补全、错误属性和错误赋值。检查 trace 时会同时核对回调输入阶段和返回值阶段。

### 真实示例的调用分布

以下为 macOS arm64 上一次 [bench:coverage](../scripts/type-coverage.mjs) 的独立构建记录。按工程和输入去重。Lambda 参数与返回值是两个不同的查询。缓存、额外成员查询、直接降为 `dynamic` 都不算新增本地推断。

| 工程 | JVM 求值 | 固定返回值 | TS 调用 | 缓存命中 | 额外展开 | 去重调用 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| query | 20 | 2 | 0 | 22 | 0 | 22 |
| kvue-jso | 5 | 0 | 0 | 5 | 0 | 5 |
| kvue-vite | 6 | 2 | 0 | 15 | 0 | 8 |
| type-system | 41 | 5 | 0 | 47 | 0 | 46 |
| 合计 | 72 | 9 | 0 | 89 | 0 | 81 |

加入 `Signals.kt` 后共 81 项，JVM 直接求值占 **72/81，约 88.9%**，另有 9 个固定结果。逐调用 TS 查询 0 次，额外成员展开 0 次，没有动态降级。这些数据反映四个工程的实际使用情况。[Vue 公开函数按导出名等权统计](../benchmarks/vue-types/README.md)时，125/136 个代表调用能离线通过，6 个在本地报告投影失败，5 个仍查询 TS。

### 单次求值开销

[bench:types](../scripts/type-oracle.mjs) 每组用 40 个键预热，再测 160 个不同输入，随后复用这些输入测量缓存命中。JVM 只读取一份复制到无监听地址的快照。强制 TS 对照使用同一个常驻 TS 6 工作线程。两边使用相同的记录、键和函数类型，Vue 的记录每次有不同的字段名。后两个回调样本测量 K2 推断完 Lambda 后的最终求值阶段。

单位为微秒。包括本地求值或 IPC、Checker 和返回投影，不包含启动、整个工程的编译、IDEA 弹窗绘制或用户访问延迟字段的成本。各组的绝对值受机器负载和 JIT 影响。

| 输入 | JVM P50 / P95 | 精确缓存 P50 / P95 | TS 往返 P50 / P95 |
| --- | ---: | ---: | ---: |
| 映射与模板键 | 34.5 / 51.8 | 0.25 / 0.46 | 5582.2 / 16749.3 |
| 静态键记录 | 24.3 / 36.0 | 0.42 / 0.67 | 6893.3 / 20878.3 |
| `ref(row)` | 118.8 / 152.3 | 0.54 / 0.88 | 13400.8 / 38719.4 |
| `reactive(row)` | 46.4 / 80.8 | 0.38 / 1.08 | 12563.0 / 32081.5 |
| `computed(getter)` | 42.3 / 202.7 | 0.50 / 1.38 | 7415.4 / 24878.3 |
| `watch(getter, callback)` | 45.0 / 77.5 | 0.33 / 0.75 | 7752.0 / 24816.0 |

### 单轮 KLIB 构建

[bench:types:build](../scripts/bench-type-build.mjs) 使用 `type-system` 工程重复五次 KLIB 构建，检查没有写出投影接口。预热工具链和插件后每次使用新 JVM 和新声明快照，计时不含下载和 JS 链接。本次本机值为 3121、3118、3126、3123、3114 ms，中位数 3121 ms。此前版本的双轮测量使用不同环境，不能直接计算提速比。

设置 `KJS_INFERENCE_TRACE` 为可写路径可观察求值路径、结果种类、耗时和回退原因。`KJS_INFERENCE_MODE=checker` 仍可强制对照。旧的 `KJS_PROJECTION_BACKEND=materialize` 已移除。
