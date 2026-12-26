# 命名类型、构造器和 Kotlin 绑定

[可运行示例](../examples/native-store)用 TS 6 的声明和 Kotlin 类型推断共享一组对象。该功能依赖默认启用的 kjs 编译器插件，显式的 `compilerPlugins: []` 会关闭插件。源码无需手写 `external class`、`Shape_*` 或 `asDynamic()`。

```kotlin
import local.store.Book as JsBook
import local.store.BookSummary
import local.store.Page
import local.store.Store
import local.store.default as BookStore
import npm.vue.Ref

fun title(page: Page<JsBook>): String = page.current.title
fun preview(book: BookSummary): String = book.title
fun replace(cell: Ref<JsBook>, value: JsBook) { cell.value = value }
fun selected(book: JsBook): String = Store.create(book).get("title")
```

## 声明与运行时身份

| 对象 | 负责什么 |
| --- | --- |
| [TsSymbol](../tool/symbols.mjs) | 区分符号、原始声明、导出名、实际加载入口及源位置。记录类型、值、命名空间和插件提供的调用契约。Kotlin `as` 只改变当前文件中的拼写 |
| [TsType](../compiler/fir/TypeModel.kt) | 用值描述类型、重载、实参和运算。引用以声明 ID 相连，工作进程和 KLIB 都无需保留 TS Program |
| [TsView](../compiler/fir/TsView.kt) | 将声明或实例化后的表项关联到 K2 类型，提供接收者作用域与结构赋值检查。作用域按宿主会话缓存，实际 FIR 成员由当前会话生成 |
| [KotlinBinding](../compiler/fir/KotlinBinding.kt) | 给接收者增加插件指定的 Kotlin 调用形式。符号和运行时对象仍各自独立，两个同形组件可以复用一份调用契约 |
| [IR 降低](../compiler/fir/LowerJsMembers.kt) | 保留真实 JS 接收者，区分 `new`、普通调用、方法调用、属性读写和 `instanceof`。构造器与参数只求值一次 |

同一个 class 同时提供命名类型和构造器值。默认 CLI 路径为类型生成指向带有 `@JsView` 的共享 `jsinfer` 的 typealias，为值生成外部引用。IDEA 和 [原版 Kotlin 2.5.0 编译实验](stock-compiler.md)使用 FIR 类型符号和伴生对象表达这两个空间。类型专用的导出没有运行时引用。命名空间值可以访问 `Catalog.load()`，星号导入则在当前 Kotlin 文件内引入模块的候选。

## 检查规则

- `Store<Book>(book)` 和 `Store.create(book)` 产生带实参的实例。方法中的 `K extends keyof T` 和 `T[K]` 再用它求值。Kotlin 泛型函数、变量和容器传递构造器时保留调用能力。
- 只有构造签名时，`Ctor(args)` 生成原生构造。仅可调用的对象使用 `value(args)`。两种签名同时存在时，`value(args)` 调用，`value.newInstance(args)` 构造。两套重载各自检查，错误参数不会尝试另一种运行时操作。
- 对直接提供 JS 构造器的声明可以写 `obj is BookStore`、`obj !is BookStore` 和 `obj is Store<*>`。检查使用真实构造器的继承链。泛型实参在 JS 运行时已经擦除，不能用 `is Store<Book>` 证明它。纯 interface、类型别名和 type-only 重导出没有可供运行时调用的构造器。
- 在本地声明的普通 Kotlin 类可以按其已知公开属性传给匹配的 TS 接口。含 setter 的目标要求源属性也可写，并能接收对应值。Kotlin `Int` 可以提供只读 JS `number`，任意 JS `number` 不能安全写回 `Int`。给可变 `Book[]` 传入 `ArrayList<KotlinBook>` 可能让 JS 插入无 Kotlin 原型的对象，编译器拒绝这种写入通道。外部记录也不能仅凭同形获得 Kotlin 类身份。
- [声明预处理](../tool/type-ir.mjs)提取约束、默认值和可见成员。私有、受保护成员只贡献身份约束。成员上的泛型可以遮蔽外层同名参数。对本地不能求解的调用，按环境的 `typescript.fallback` 处理。传给 TS 的请求包含声明和正确操作，已证明不成立的调用直接报告。
- [命名类型表](../compiler/fir/NamedTypes.kt)将泛型实参计入身份。读取 `Page<Book>.current` 无需展开 `next` 链。序列化先访问所有签名根，按广度收集嵌套类型，深层应用可以保留声明引用。存在独立的声明数量、求值深度和 KLIB 索引大小上限。

## CLI 和 IDEA 的适配边界

本开发分支的 IDEA 2026.3 插件只使用原版 K2。运行 `npm run pack:idea:store`，在 `release/native-idea/` 中取得插件 ZIP 和 `native-store-starter.tar.gz`。解压后在示例目录执行 `npm ci --ignore-scripts`、`npx kjs setup` 和 `npx kjs idea`。也可以安装同目录的插件 ZIP 后打开 `kotlin.json`。项目要用示例附带的本地 kjs，与已发布的 0.0.3 共用基础版本号。

### 编辑器

- [IDEA 绑定](../tool/symbols.mjs)将具名别名指向由 [FIR 声明生成扩展](../compiler/fir/EditorDeclarations.kt)提供的符号。`Store<T>` 的类型参数参与 K2 替换。伴生对象提供构造、静态方法和构造器值，实例作用域按接收者的实际参数推断 `get`。同源的 `export type` 不能凭空获得构造器。原生 K2 仍会拒绝对纯接口和已擦除的具体泛型实参做运行时判断。
- [结构兼容检查](../compiler/fir/EditorSupertypes.kt)只为满足 TS 读写契约的普通 Kotlin 类建立编辑期类型关系。简单接口的字段由使用方包内的 FIR 扩展属性提供，原 Kotlin 数据类无需添加 `override` 或可选属性。可写属性还要通过反向写入检查。`@JsName` 字符串、`@JsIgnore`、可见性和 setter 参与匹配。
- [匿名视图](../compiler/fir/EditorViews.kt)通过会话内的符号和作用域提供成员，保留可空访问及小记录的单字段公共视图。[编辑器提示](../idea/src/ProjectionHints.kt)在原生 K2 诊断以外附加 TS 字段路径和可读差异。原始诊断和修复仍由 Kotlin 插件提供。
- 结构匹配限于非泛型、无额外父类、具有可解析显式属性类型的本地类和已知的有限记录。匿名公共视图只为至多 32 个字段的普通记录建立，未实现任意字段子集的结构格。TS 默认类型参数使用固定的常用参数个数，支持 `Ref<T, S = T>` 的单参数形式，并未覆盖同一别名同时使用所有可选参数个数的情况。复杂条件别名、特殊类型运算和跨模块赋值仍应通过 `kjs check` 复核。
- 当前依赖 Kotlin FIR 版本相关的声明生成 API 和伴生对象归属信息。测试针对 IDEA 2026.3（263 系列），升级宿主时需重新验收。

### 独立编译器

`kjs compile --stock` 在独立 JVM 内复用上述符号和作用域。`npm run test:store:stock` 对照两条路径的业务 JS、声明文件和 KLIB 投影索引，并检查编译器类的实际加载来源。范围与限制见[原版编译器实验](stock-compiler.md)。

默认路径的[覆盖层](../compiler/overlay/Overlay.kt)只在独立 Kotlin 编译器的工作目录生成匹配现有 K2 方法签名的类。它不读取或重写 IDE 内置 Kotlin JAR。下表描述 CLI 编译路径。

| 适配位置 | 目的 |
| --- | --- |
| 类型检查状态、成员作用域、可空合并 | 保留结构赋值规则、接收者视图和条件表达式的共同类型 |
| FIR 冲突收集和类型解析 | 允许同一 TS 声明的成对类型和值，填入默认实参，在 K2 缓存类型之前区分泛型应用 |
| JS 外部接口与擦除类型检查 | 只允许已确认构造器的 `is`、`!is`，IR 从干净文件或改动文件解析实际构造器 |
| 可读类型渲染 | 保留声明名和实参，匿名对象显示有长度限制的字段摘要 |
| K2 参数化诊断渲染 | 对投影相关错误附上源码路径和已知的结构差异，保留 K2 原有的诊断类别和标记范围。见[示例](type-system.md#投影错误如何定位) |
| CLI KLIB 分片写入 | 避免把无扩展名别名中的斜杠写入分片文件名，保留完整包名 |

主验证目标为 Kotlin 2.5.0。2.4.21 借助旧版的类型展开入口复用同一套别名映射。该版本已验证 Promise 别名、常量、泛型回调和多环境产物。原生集合仍依赖 2.5.0，数组、函数与可空 TS 别名的完整验证也以 2.5.0 为准。

[Vue 的 Ref](../integration/native/Classes.kt)覆盖 `Ref<JsBook> = ref(book)` 和 Kotlin 本地行类型。符号键参与身份判断，即使在补全里不可见也要保留。省略 `Ref<T, S = T>` 中的 S 时，直接沿用 Kotlin 的 T。可选属性在普通模式比较可读集合，开启 `exactOptionalPropertyTypes` 时保留对显式 undefined 的限制。

## 跨包

[独立 npm 测试](../integration/named-klib.test.mjs)中的生产包返回 `Page<Book>`、`Box<Book>`、构造器值和别名。可从公开 npm 模块引用的类型在 `.d.mts` 中使用 `import("models").Page<import("models").Book>` 等引用，构造器声明使用 `typeof import("models").Box`。本地声明使用结构类型或私有类型别名，避免从消费端引用生产者源码路径。

Kotlin 消费端读取 KLIB 中可达的命名声明、类型实参和操作签名。运行时仍须安装实际调用的 JS 依赖。仅有 KLIB 时不能向下游 TS 服务提交属于生产者的临时句柄。依赖原始 Checker 的未解规则会明确报告缺失信息。

测试先用 Node 保存上游包创建的列表，然后移走上游 JS 和两份 TS 声明。下游仅凭 KLIB 恢复 `Box<Book>.get`、`Page<Book>.current` 和构造器值，能读取 501 个字段中最后一项，并拒绝未知键和只读写入。两个包共享运行时后，下游的 `is ArrayList<*>` 识别出原列表。Kotlin 追加、清空、再追加后，JS 保留的旧引用可继续 `push`，Kotlin 端读到 `after/js`。

## 验证

| 命令 | 覆盖范围 |
| --- | --- |
| `npm run demo:store` | 运行本地 TypeScript 书架容器，验证同一个 Kotlin 列表与行对象 |
| `npm run test:store` | 类型专用导入、别名、重导出、对象和类、继承、混合签名、成员错误、泛型与回退 |
| `npm run test:named-klib` | TS 6 独立消费者，删除生产者源码和声明之后的 Kotlin 消费者 |
| `npm run test:idea:store` | 原生导入、补全、错误、未保存编辑和导航。另一个临时生产者只留下 npm 清单和 KLIB，检查 `Page<Entry>`、`Index<Entry>.get` 和构造器值的跨包补全 |
| `npm run test:idea:references` | Kotlin 导出属性在 Kotlin、JS、TS 和 Vue 中的重命名与整体撤销 |

支持范围由这些样例与回归覆盖。任意 TS 语法组合、任意 Vite 加载器和其他语言服务仍可能需要专门支持。协议当前面向 TS 6。
