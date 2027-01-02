# KotlinBinding 与 TsView 的组件调用

从 `0.27.0-bindings.1` 起，kjs 可以从 npm 包发现 Node 绑定插件。第一版验证了一个具体问题。Kotlin 导入一个 JavaScript 对象后，插件能否让它在指定作用域里按 Kotlin 的 `operator fun invoke` 规则调用，并在赋值、泛型替换和 KLIB 传递后保留这项能力？

## 运行示例

在仓库根目录执行 `npm ci` 和 `npm run demo:bindings`。打开终端显示的地址，再点击三本书。页面下方的书名由 Kotlin 回调更新。可在 `examples/vue-bindings` 里执行 `npx kjs idea` 打开配套的 IDEA 2026.3 实例。

[App.kt](../examples/vue-bindings/src/App.kt) 通过源码根路径导入 [BookCard.vue](../examples/vue-bindings/src/components/BookCard.vue)。示例使用 KVUE 0.0.2 的原始 npm 产物。

```kt
import `components/BookCard.vue`.default as BookCard
import local.catalog.findBook

private fun <T> identity(value: T): T = value
private class Holder<T>(val value: T)
fun getCard() = BookCard

// 在 KVUE 的 RenderFun 中
val card = BookCard
val holder = Holder(identity(card))
holder.value(
    book = findBook(2.0),
    onSelect = { book -> println(book.title) }
)
```

Vue 的 Props 要求 `book: Book`，可选 `disabled: boolean`。事件 `select: [book: Book]` 投影成可选的 `onSelect: (Book) -> Unit`。`Book` 来自 [catalog.ts](../examples/vue-bindings/src/catalog.ts)，其 `number` 类型的 `id` 在 Kotlin 中为 `Double`。

同一个 npm 插件还可以通过 `editor.project` 为 IDEA 的 Kotlin 源码贡献声明、诊断和导航，详见[原版 IDEA 书架实验](stock-idea.md)。

## 虚拟 Kotlin 源文件

绑定插件可以通过 [`virtualKotlin` v1](../tool/index.d.mts) 把宿主文档交给 Kotlin 编译器。CLI 和 Vite 都会发现这些输入，工程可以完全没有手写的 `.kt` 文件。适配器无需写入源码目录，也无需先启动开发服务器。

下面的适配器把以 `#!kotlin` 开头的 `.card` 文件的其余内容作为 Kotlin 源码。

```js
import { createHash } from "node:crypto"

export default {
  name: "cards",
  virtualKotlin: {
    version: 1,
    extensions: [".card"],
    compile({ relativePath, text }) {
      const header = "#!kotlin\n"
      if (!text.startsWith(header)) return
      const kotlin = text.slice(header.length)
      if (!kotlin.trim()) return
      const id = createHash("sha256").update(relativePath).digest("hex").slice(0, 16)
      return {
        file: "Card_" + id + ".kt",
        kotlin,
        mappings: [{ generated: 0, original: header.length, length: kotlin.length }]
      }
    }
  }
}
```

- 每个环境中，同一扩展名只能有一个提供者。按 `kotlin.json` 的源根扫描，`src/Book.card` 按 `src/Book.card.kt` 匹配 Kotlin 的 `include`。宿主和逻辑路径都遵守 `exclude`。
- `compile` 是同步、可重复调用的转换。输入提供绝对路径 `file`、用正斜杠分隔的项目相对路径 `relativePath`、`root`、`environment` 和按 LF 规范化的 `text`。返回空值表示不认领。输出文件名应稳定且在环境内唯一，只使用字母、数字、下划线和短横线，以字母或下划线开头，以 `.kt` 结尾。
- `mappings` 按生成代码中的起点排序，使用从零开始的 UTF-16 偏移量。只为复制自宿主的片段标注范围，合成包装代码无需映射。CLI 错误与 Vite 的代码框会指回原文件。
- Vite 的宿主转换插件可通过 `virtual:kjs-source/<file>` 导入该单元公开的 Kotlin/JS 导出。例如上例使用 `"virtual:kjs-source/" + result.file`。这要求按文件输出 ESM。源文档变化直接触发更新，生成的 Kotlin 未变时保留宿主自己的更新流程。
- [源码发现](../tool/virtual-sources.mjs)、导入解析和内容指纹使用内存中的源码。JVM 编译器和 KSP 需要文件路径时，kjs 在环境缓存的 `virtual-sources/` 下按需写入，内容不变时保留时间戳。删除或改名后的旧缓存不参与发现。迁移旧适配器时可实现 `isLegacySource`，核对路径及内容后跳过本插件旧版生成的文件。

## 为已有的 npm 导出提供调用

当 Kotlin 代码写下 `import npm.widgets.label as Label` 时，宿主先解析 `widgets` 的包入口和 TypeScript 声明。插件可以实现同步的 `loadExport`，只认领自己理解的值。普通具名导入只请求指定成员，星号导入会请求全部可见成员。

```js
loadExport(record, { checker, type, project }) {
  if (record.runtime !== "widgets" || !type.getProperty("prefix")) return
  return { valueType: project(checker, type), metadata: { formatter: true } }
}
```

`record.runtime` 是运行时模块说明符，包含子路径。`record.export` 保留该入口的导出名，包括 `default`。`record.declarationId` 与 `record.source` 指向解析别名后的声明。上下文中的 `exported` 和 `symbol` 分别是入口符号与实际声明符号。插件可用当前 Program 的 checker 查询类型，返回可序列化的数据，不能把编译器对象放进元数据。

没有插件认领时继续使用原有 TS 投影。若两个插件同时认领，宿主会在导入处报告冲突。一个提供者可以借助既有 `transform` 和 `generate` 提供多个重载，省略 `valueType` 时宿主尝试投影原值的字段。对包含构造签名等无法直接投影的对象，应显式提供保留给 Kotlin 的字段记录。框架约定由插件解释，kjs 保留原模块的 JS 引用。

见[泛型工厂与重导出夹具](../scripts/npm-binding-fixture.mjs)。CLI 与 IDEA 共用它检查不同版本的同名导出、属性、调用和泛型回调。声明文件参与构建指纹，额外输入通过 `watchFile` 登记。

## 插件注册

[示例适配包](../examples/vue-bindings/adapter/package.json) 通过 `package.json` 中的 `kjs` 元数据注册两个入口。

```json
{
  "kjs": {
    "format": 1,
    "requires": ["browser"],
    "plugins": ["./vue.mjs", "./kvue.mjs"]
  }
}
```

`kotlin.json` 中的 `plugins` 使用 npm 包名选择，省略时发现当前平台适用的全部插件，`[]` 全部禁用。`ksp` 和 `compilerPlugins` 分别选择 KSP 和 JVM 编译器插件。绑定插件要求 Kotlin 标准库与内置 kjs FIR 投影。显式配置 `compilerPlugins` 时需要包含 `"kjs"`。

安装和 `kjs deps` 只检查插件清单与入口。工程构建与 IDEA 导入会在当前用户的 Node 进程中执行插件代码，插件也可以提供 Kotlin 源码。仅使用可信包。若配置了 `trustedPlugins`，Node 与 JVM 插件都必须通过该列表。`trustedPlugins` 只限制外部可执行插件，不影响 KLIB 和内置 `kjs`。省略它时遵循各角色的选择，显式空数组拒绝所有外部插件。旧 `package.json.kjs` 工程未设置信任列表时按空数组处理，迁移时保留这一限制。关闭投影时也应设置 `plugins: []`，否则在加载 Node 入口前报告冲突。入口必须位于所属 npm 包内。插件包如声明 `kjs.integrity`，也要包含入口的 SHA-256。

### 为调用参数提供导航位置

插件可在 `BindingParameter.source` 里传入 `{offset, identifier}`。`offset` 是当前 `ctx.source` 的零基 UTF-16 偏移，保留原始换行。`identifier` 填原文中的名字。例如 Kotlin 参数 `onSelect` 对应 Vue 事件 `select`，应指向 `select` 的首字符。kjs 检查原文是否一致并转换为 IDEA 的换行坐标。

[Vue 适配器](../examples/vue-bindings/adapter/vue.mjs) 使用内联类型节点定位 props、事件和插槽。找不到原始声明时可以省略 `source`。位置只供当前工程导航，不写入 KLIB，也不影响绑定身份。导航本身不赋予插件对源文件的改名权限。

## KVUE 双栈的能力归属

旧示例使用独立的 Vue 绑定包和编辑器适配器。KVUE 0.0.3 候选包把入口放进同一个 npm 包。`kjs deps` 检查选取的文件与版本，`kjs why <包名>` 查看来源。工程需受信任，启用的可执行提供者还要通过 `trustedPlugins` 的筛选。

| 能力 | 提供者与选择 | 何时更新 |
| --- | --- | --- |
| 运行库、KVUI 与 DOM | 业务 KLIB 来自 `dependencies` 或 `localKlibs`，DOM 由浏览器平台提供。按模块与摘要去重 | 替换 KLIB 时重建使用它的环境 |
| 原生类型和调用 | `dev.kjs.JsType`、`JsSignature` 由 KLIB 声明携带，kjs 内置 FIR 与项目 TS 6 声明计算视图，`KjsInline` 由链接器执行 | 类型来源、转发实现和依赖版本随环境重新验证 |
| Kotlin 组件 | KSP 处理器、编译器插件与共享依赖分别按包清单选取。候选组合为 Kotlin 2.5.0、KSP 2.3.15 | 源码或生成契约变化后重新运行相应构建，不能由编辑器虚拟声明替代 |
| Vue SFC 与调用 | npm `plugins` 中的 Vue 和 KVUE 入口提供 Props、泛型、事件别名、`v-model`、插槽和 render 绑定 | 默认值与可选性应和 TS 声明相符。模板改动交给 Vue，类型变化重新检查 Kotlin 调用 |
| IDEA | 同一包内的 `editor` API 1 读取未保存快照，提供投影、导航和诊断。旧版可由独立适配器提供 | 只提交当前文档版本，撤销后恢复。禁用、卸载或发生冲突时检查包版本和具体入口 |
| Vite | 应用安装 Vue 的 Vite 插件与 `kotlinJs()`，框架包提供 HMR 清单 | 检查失败保留旧结果，修复后允许热替换或按需重新加载 |

同一能力只选一个提供者。缺包时先看 `kjs deps`。入口加载失败或编辑器协议不兼容时，根据诊断中的包名、版本和路径修复依赖，再重新同步工程。重新安装并改变插件实现后应重启已经加载旧 Node 模块的服务。禁用编辑器适配器不能改变构建的 KSP 和编译器插件选择。

验证入口为 [BookCard.vue](../examples/vue-bindings/src/components/BookCard.vue)、[绑定与 Vite 回归](../integration/bindings.test.mjs)、[编辑器提供者回归](../test/editor-plugins.test.mjs) 以及 `npm run test:idea:bindings`。

## 从模块到调用

接口类型见 [tool/index.d.mts](../tool/index.d.mts)，加载与生成见 [tool/bindings.mjs](../tool/bindings.mjs)。使用同步的 ESM 默认导出，当前不支持顶层 await 和异步钩子。

| 阶段 | 输入和职责 |
| --- | --- |
| `resolveId` | 接收反引号路径、源码根与环境，返回当前环境内的真实文件。多个插件同时命中会报错。原有 `local.*`、`npm.*` 与 `node.*` 入口继续使用原解析器 |
| `load` | 由命中路径的插件读取模块，返回按导出名索引的值类型和元数据。`project` 可将当前 TS Checker 中的具体类型转成可传递的 TsType 树。`watchFile` 登记额外类型输入 |
| `transform` | 各插件按发现顺序处理原始导出描述。普通声明和插件共享 [TsSymbol](../tool/symbols.mjs)，保留原始声明 ID、类型、值、命名空间和运行时入口。Kotlin `as` 别名不参与身份计算 |
| `generate` | 按符号给出 `KotlinBinding`，包含操作名和具名参数表。`invoke` 独占一个调用规则，`overloads` 允许多个提供者共同贡献候选。重复签名会报错 |
| `lowerings` | 将插件名与操作名映射到本环境的 Kotlin 适配函数、可选上下文和返回类型。`kotlin` 可提供适配函数源码 |

[Vue 插件](../examples/vue-bindings/adapter/vue.mjs) 通过 `@vue/compiler-sfc` 提取 setup 脚本，使用 TS 6 解析类型别名、接口、导入与宏的参数类型。[KVUE 插件](../examples/vue-bindings/adapter/kvue.mjs) 消费这些 Props 和事件，指定 `RenderGroup` 上下文及 `ElementNode` 返回类型。Vite 仍通过 `@vitejs/plugin-vue` 编译和加载真实组件。

### FIR

一份契约由原始记录、插件操作、上下文、结果和参数列表共同确定。相同模块内的同形组件可以共用视图，导出和运行时对象保持独立。生成的外部值是带 `@JsView` 的 `jsinfer`，不会创建每个组件专属的 Kotlin 包装类。

[TsView](../compiler/fir/TsView.kt) 随 Kotlin 类型传递。K2 查询具体接收者作用域时才生成 `invoke`，包含参数名、可省略标记、回调参数类型和需要的上下文。IDEA 在编辑尚未完成的调用时也会查询 K2 候选。显式扩大至 `Any`、无约束的 `T` 以及调用契约不兼容的分支都不能直接调用。可空接收者可通过 `?.invoke` 调用。

### IR

[FIR 生成的声明标识](../compiler/fir/KotlinBinding.kt) 将选中的操作传给 [IR 转换器](../compiler/fir/LowerJsMembers.kt)。普通 JS 函数仍按原来的动态调用处理。插件操作会计算一次实际接收者，只把已提供的实参写入无原型对象，再调用适配函数。Kotlin 已排好的副作用顺序得以保留。省略的属性与显式的 `false` 分别处理。

适配函数须为可唯一定位的顶层函数，签名为 `(jsinfer, [上下文], dynamic) -> 结果`，默认结果为 `Unit`。KVUE 示例用组件原值创建 `ElementNode`，写入属性和监听器，最后将节点加入实际调用位置的 `RenderGroup`。赋值和泛型传递不创建 JS 组件包装对象。

### 回调作用域

对于返回 `void` 的事件，可以在消费端插件的 `lowerings` 中按参数名声明[异步回调策略](coroutines.md#事件回调)。`"*"` 可设置默认值。未声明的事实保留为未知。

```js
lowerings: {
  listen: {
    adapter: "events.attach",
    context: "dev.kjs.coroutines.JsTaskScope",
    callbacks: {
      onSave: { scope: "context", waits: false, handlesRejection: true }
    }
  }
}
```

- `waits` 记录宿主是否等待，`handlesRejection` 单独记录谁负责错误处理。只有明确声明处理拒绝才免除 `KJS_IGNORED_PROMISE` 提示。实现这些保证是适配器的责任。
- `scope: "context"` 需要 `context`。操作的适配函数增加第四个参数 `suspended: dynamic`，参数顺序为接收者、上下文、`props`、`suspended`。IR 按调用处的 Kotlin 类型填写 `suspended.onSave`。作用域内通过挂起函数类型调用处理器，才能让它继承当前 Job。同步处理器直接调用。省略的回调不生成键。
- `scope: "caller"` 或未指定作用域时，宿主不接管调用方的任务。若某个操作完全没有 `context` 作用域的回调，沿用原先的适配函数参数表。

[测试适配器](../integration/async/host/adapter.mjs)展示了如何注册错误处理并在释放时移除监听器。[生命周期用例](../integration/async/host/lifecycle.mjs)通过 Vue 的 `onUnmounted` 和 Vite 的 `import.meta.hot.dispose` 释放各自的任务。策略与适配函数均由本地插件提供，KLIB 只传递操作与类型契约。

### KLIB、增量和边界

- KLIB 保存公开视图中的调用契约和操作名。下游从当前插件找到适配函数，缺少相应实现时调用会报错。Kotlin 专有的 `invoke` 不写成 TS 可调用签名。没有原生值类型信息时，直接导出的组件值保守写为 `unknown`。
- KLIB 制作者必须为运行时组件提供 npm 子路径，对应 `<包名>/<组件路径>`。集成测试先将 SFC 打成 ESM，再删除上游源码。下游使用 KLIB 完成推断，运行时加载该 ESM。
- KSP 生成的 `ComponentDefinition<out Grid<*>>` 与普通定义使用相同的 HMR 注册流程。建议将供 JS 直接导入的顶层函数和组件实现放入不同 Kotlin 文件，混合导出还需要通知普通 JS 导入方。
- 修改模板但保留契约时，开发编译器复用 Kotlin 输出。修改 Props 或事件签名会重新建立受影响环境的编译上下文。失败时保留上一次成功输出。
- 入口仍须有源码根内的物理文件。`resolveId` 可接收由 TS paths 或 Vite 解析的 `resolved`，返回路径或 `{file, runtime: "virtual:labels/source"}`。后一种形式由物理文件提供 IDE 和 CLI 的类型与更新来源，运行时模块由相应的 Vite 插件加载。TS 和 Vite 别名冲突会报错。

### 重载和组件契约

`overloads` 的每个签名带有 `operation`、可选 `generics` 和参数表。类型变量用 `["param", "T"]` 引用，K2 从实际参数推断类型。`key` 可将 Kotlin 的合法参数名映射到含冒号的 JS 属性，例如 `onUpdateModelValue` 对应 `onUpdate:modelValue`。KLIB 仅保存这些数据。下游自己决定加载哪些适配器。

[泛型组件测试](../integration/bindings.test.mjs)从 `book: T` 推断 `onSelect` 的载荷，检查 `defineModel` 的更新事件、`defineExpose` 的可空实例及 `defineSlots` 的回调。每次调用由 K2 独立推断。组合后的作用域仍保留类型变量，`row: T`、`meta: { current: T }` 和 `previous?: T` 分别得到本次调用的行类型、嵌套行类型和可空行类型。

[Grid.vue](../integration/fixtures/generic-slot/Grid.vue) 与 [GridUse.kt](../integration/fixtures/generic-slot/GridUse.kt) 是 CLI 和 IDEA 的共用输入。组件约束为 `T extends { readonly id: number }`。传入含 `id`、`isbn` 的原生 `ArrayList` 后，`cell.item` 和 `cell.previous` 只暴露这两个业务字段，`rowKey = "title"` 在字符串处报告 TS2322。缺少 `id` 的行报告 TS2344。

- 绑定插件通过 `project(checker, type)` 保留嵌套的 `param`。FIR 端从契约创建[泛型记录](../compiler/fir/BindingRecords.kt)，K2 为每次调用替换实际类型。运行时直接使用原插槽对象，KLIB 只需保存原契约。没有为每种行生成额外的 Kotlin 源文件。
- 结构约束在 K2 推断之后检查。`keyof T` 目前检查可枚举字段的字符串字面量。运行时计算的字符串仍需调用方保证合法。只有一个必填只读数组参数时，原生集合模式还接受 `ArrayList<T>`，不进行复制。
- 对声明了相关注解的编辑器插件，[EditorClass](../tool/index.d.mts) 还可提供类型参数上界、方法与带注解的直接嵌套类。嵌套类的普通属性也带有类型和导航锚点，按 `类名.字段名` 查找来源可区分不同插槽的同名字段。旧版宿主可能缺少这些字段。

当前示例适用于类型式 Props、固定元组事件、泛型变量、数组、可独立分析的暴露对象和单个作用域参数。任意条件类型、复杂依赖约束和完整模板检查仍需要 Vue 工具。

## 虚拟 DSL 作用域

框架可在 `generate` 贡献调用签名后通过 `projectDsl(symbol, ctx)` 提供接收者和返回类型。见 [API](../tool/index.d.mts) 与[无框架 npm 夹具](../scripts/npm-binding-fixture.mjs)。以该夹具的调用为例。

```kt
import npm.`sample-controls`.Badge as badge

class Person(val name: String)
private fun <T> forward(value: T) = value
fun label() = forward(badge)(item = Person("Ada")) { item.name }.done()
```

插件声明泛型 `T`、`BadgeScope<T>.item` 和 `BadgeNode.done()`。K2 从实参推断 `Person`。IDEA 能补全 `name`，访问未声明的字段会报错。原始值仍来自 `sample-controls`，包名中的连字符、scope 以及子路径在入口和可移植签名中按相同规则解析。

- `scopes` 声明虚拟分类器、实际基类及其方法或属性。默认放在 `ctx.packageName` 下，`exported` 使公开名称在原模块可见。用 `ctx.kotlin` 嵌套 Kotlin 类型和泛型参数。`object` 让伴生符号在 IR 中指回导入值，`dslOwner` 解析伴生导入。真实导出优先。
- `trailing` 位于所有普通参数之后，保证尾随 Lambda 进入指定的内容作用域。`returnsSelf` 只用于运行时确实返回原对象的基类方法，保留其原始重载。
- `adapter`、`writer` 和显式注册的 SAM 工厂由本地插件提供。成员调用在 IR 中传入实际接收者、可选的原始键和参数。`preserveAnnotation` 允许后续编译器插件处理必须保留的内容块。只有直接 Lambda 可以复用 SAM 工厂。
- `scopes` 模式与 `declarations` 源码模式互斥。虚拟分类器不应作为 JS 构造器或反射类型使用。KLIB 只保留可移植签名，不能用生产端提供的代码选择消费端适配器。

### 保留调用类型参数

结果作用域的 `parameters` 按名称引用调用的泛型参数。例如 `Table<T>` 的 `observe((T) -> Unit)` 和返回的 `Table<T>` 共享本次调用推断出的 T。方法可通过 `generics` 单独声明泛型，两处均接受名称或带具体上界的 `{name,bound}`。未声明的类型变量在装载插件时报告。

按父级在前的顺序声明 `nestedIn`。例如公开对象 `RowsView` 下声明 `Slots`，再给 `cell` 指定 `nestedIn: "RowsView.Slots"`。调用者可以直接引用 `RowsView.Slots.cell<Person>`。成员属性默认只读。可写属性通过 `setter` 指向一个额外的运行时函数，依次接收实际接收者、可选的键和值。

`dslOwner(name, {module,exports})` 也适用于文件模块。可将伴生符号关联到该模块的 `default`，无需额外生成 JS 导出。两个目录中同名的模块各自拥有分类器，不能混用它们的引用。

### 内容块中的必填项

在 `projectDsl` 的返回值里，`content` 将尾随块里的虚拟成员与参数关联。下例中，调用者可以提供 `detail`，也可以在当前内容块里调用 `slots.cell { ... }`。

```js
content: {
  members: [{ scope: "Cells", method: "cell", parameter: "detail" }],
  body: "fallback"
}
```

`scope` 指向本次投影声明的作用域。`body` 可省略，指定后其余正文对应这个输入。只统计当前接收者上直接解析成功的调用。条件语句、其他组件的内层块及任意帮助函数均不能保证提供该输入。声明重复、显式参数和成员冲突，以及缺少必填项都会收到诊断。宿主只读 FIR，声明的执行和内容的惰性仍由适配器决定。

### 双向绑定

`writes: [{name:"model",value:"item",change:"onItem"}]` 将可写目标关联到输入和单参数更新事件。同一对可以声明多个别名。必填的 `item` 可通过显式值或一个绑定提供。显式值仍可搭配回调，绑定不能同时搭配显式值、回调或另一个别名。

FIR 在实参推断后检查可写性、setter 可见性和事件参数能否赋给目标，随后把左值交给本地适配器。适配器负责读写及回调注册。宿主不会先调用 getter 或执行回调。

若框架对特定写回目标有转换约定，可在某一条 `writes` 上添加 `coerce: {target:"kotlin.String", writer:"demo.normalize"}`。本例中只有非空的 `String` 左值使用这个适配器。初始读取、setter 和参数互斥仍按原规则检查。可空目标、泛型实例和其他绑定不会继承此转换。

### 可选值的包装与省略

适配器可以提供 `inputBox: { type: "demo.Option", factory: "demo.present", omitted: "demo.Option.Skip" }`。名称都指向已解析的 Kotlin 声明。单例 `omitted` 可省略，只有已登记的单例才代表不传键。框架在构造最终 JS 对象时处理内容拆箱和省略。显式 `kotlin.js.undefined` 保留键，允许传入空值的声明可以接收 `null`。

FIR 对可选标量联合检查原始载荷。局部只读变量与直接返回其参数的泛型函数可以保留字面量证据。无法恢复表达式时检查包装的类型参数。整个过程不执行工厂或属性 getter。

## 公开 JS 值

绑定插件可通过同步的 `projectExports({files,root})` 把一个额外的 ESM 名称挂到已有 Kotlin 声明上。每个文件都提供 `file` 和按需读取源码的 `read()`，包括 KSP 本次生成的文件。应从组件模型或生成器提供的元数据取值。普通类与显式导出保持原名。

```js
projectExports() {
  return [{
    name: "makeCard",
    origin: "CardView",
    factory: "cardFactory",
    type: "<T>(row:T) => {readonly row:T}"
  }]
}
```

`origin` 与 `factory` 是已公开的 JS 名称。工厂须为无参同步函数。模块初始化时调用一次，包入口、再导出与直接导入对应 Kotlin 文件均引用同一个值。工厂可以位于另一个生成文件。已隐藏或缺失的符号、重名和额外的 TS 语句会让构建失败。插件负责返回与运行时一致的单一 TS 类型表达式。只支持 ESM。

IDEA 使用相同的按文件声明。若插件能处理未保存的 Kotlin 声明，`editor.project` 可同时返回 `exports: [{owner: cls.anchor, name, type}]`。更新只替换本插件拥有的条目，空数组删除这些条目，省略字段保留编译器的声明。JS 端的别名可导航至原 Kotlin 符号，保持独立命名。磁盘文件不随编辑写回。

对于只改变插件投影的注解字符串，可在 `editor.projectionAnnotations` 中登记已经在 `editor.annotations` 中声明的限定名。这样编辑别名时仍会重新生成插件声明，同时保留没有变化的 Kotlin 类签名。该列表不接受 `kotlin.*` 或 `dev.kjs.*`。表达式、插值、类型变化、成员增删和 Kotlin 自身的 JS 命名仍使用常规检查。磁盘与内存中的同一公开值应由同名插件提供。

## 验证

- `npm run test:bindings` 运行[集成测试](../integration/bindings.test.mjs)，涵盖普通 JS 插件、两个同形组件、实际 Vue 渲染、可选参数、乱序求值、K2 反例、增量恢复和独立 KLIB 消费。
- `npm run test:idea:bindings` 在仓库外安装打包后的 kjs，用真实无界面 IDEA 检查参数、回调补全和无效调用。
- `npm run pack:bindings` 生成 `release/vue-bindings-starter.tar.gz`。解压后进入 `vue-bindings` 目录，执行 `npm ci` 和 `npm run dev`。

其他文档内的脚本和表达式可以使用实验性的[嵌入式 Kotlin 文档接口](embedded-kotlin.md)。
