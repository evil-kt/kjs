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

同一个 class 同时提供命名类型和构造器值。kjs 为类型生成指向带有 `@JsView` 的共享 `jsinfer` 的 typealias，为值生成外部引用。K2 仅对同一个 TS 声明的成对符号允许重名。类型专用的导出没有运行时引用。命名空间值可以访问 `Catalog.load()`，星号导入则在当前 Kotlin 文件内引入模块的候选。

## 检查规则

- `Store<Book>(book)` 和 `Store.create(book)` 产生带实参的实例。方法中的 `K extends keyof T` 和 `T[K]` 再用它求值。Kotlin 泛型函数、变量和容器传递构造器时保留调用能力。
- 只有构造签名时，`Ctor(args)` 生成原生构造。仅可调用的对象使用 `value(args)`。两种签名同时存在时，`value(args)` 调用，`value.newInstance(args)` 构造。两套重载各自检查，错误参数不会尝试另一种运行时操作。
- 对直接提供 JS 构造器的声明可以写 `obj is BookStore`、`obj !is BookStore` 和 `obj is Store<*>`。检查使用真实构造器的继承链。泛型实参在 JS 运行时已经擦除，不能用 `is Store<Book>` 证明它。纯 interface、类型别名和 type-only 重导出没有可供运行时调用的构造器。
- 在本地声明的普通 Kotlin 类可以按其已知公开属性传给匹配的 TS 接口。含 setter 的目标要求源属性也可写，并能接收对应值。Kotlin `Int` 可以提供只读 JS `number`，任意 JS `number` 不能安全写回 `Int`。给可变 `Book[]` 传入 `ArrayList<KotlinBook>` 可能让 JS 插入无 Kotlin 原型的对象，编译器拒绝这种写入通道。外部记录也不能仅凭同形获得 Kotlin 类身份。
- [声明预处理](../tool/type-ir.mjs)提取约束、默认值和可见成员。私有、受保护成员只贡献身份约束。成员上的泛型可以遮蔽外层同名参数。对本地不能求解的调用，按环境的 `typescript.fallback` 处理。传给 TS 的请求包含声明和正确操作，已证明不成立的调用直接报告。
- [命名类型表](../compiler/fir/NamedTypes.kt)将泛型实参计入身份。读取 `Page<Book>.current` 无需展开 `next` 链。序列化先访问所有签名根，按广度收集嵌套类型，深层应用可以保留声明引用。存在独立的声明数量、求值深度和 KLIB 索引大小上限。

## CLI 和 IDEA 的适配边界

[覆盖层](../compiler/overlay/Overlay.kt)在工作目录生成匹配现有 K2 方法描述符的类。每个入口必须匹配一次。常规 Kotlin 类型、普通重名声明和缺少 kjs 回调的工程继续走原有逻辑。开发时应通过 `npx kjs idea` 启动对应的 IDE 副本。当前宿主为 IDEA 2026.3，插件单独安装到未适配的 Kotlin 编译器中无法提供这些行为。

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
