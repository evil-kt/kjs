# 跨模块互操作与运行时

适用于 kjs `0.0.1`。在仓库根目录运行 `npm run test:interop` 可复现跨包、绑定插件、共享运行时和集合互操作的用例。`npm run bench:members` 单独构建书架样例，测量生产包。

## Kotlin 与本地 TS 互相引用

[可运行的书架示例](../examples/interop/README.md)还包含结构重载、文件级导出和惰性迭代。仓库依赖已安装并完成 CLI 构建时，执行 `npm run demo --prefix examples/interop`。

第一轮用 TypeScript 6 的独立声明提取导出签名。在同一环境中，若签名引用 Kotlin 顶层类，kjs 保留该类的 Kotlin 限定名。K2 能用原来的类检查调用。下面的例子中，`rename` 的实参和返回值都属于 `demo.Book`。

`src/api.ts`

```ts
import { Book as Title } from "virtual:kotlin"

export function create(title: string): Title {
    return new Title(title)
}

export function rename(book: Title): Title {
    book.title += "!"
    return book
}
```

`src/Book.kt`

```kotlin
package demo

import local.api.create
import local.api.rename

class Book(var title: String)

fun run(): String {
    val book: Book = create("Ada")
    val updated: Book = rename(book)
    check(updated === book)
    return updated.title
}
```

启用 `-Xir-per-file` 后也可从 `./Book.kt` 导入。第一轮的临时声明仅用于记录导入身份，最终检查使用刚链接的真实声明。将 TS 中的 `book.title` 改为 `book.email` 会得到 TS 的字段错误和 Kotlin 关联位置。传入字符串代替 `Book` 会在 Kotlin 调用处报错。两种错误均不能覆盖上一次成功构建的产物。

这条路径要求 TS 导出可以单独生成声明，类名能唯一定位。先使用同一环境中的非泛型顶层类和具名导入。跨环境重名类、嵌套类、依赖反向求值的 TS 隐式返回类型仍须拆开依赖或补充显式类型。TS 代码仍须遵守 ESM 循环初始化顺序，避免模块初始化期间提前读取对方的值。

## KLIB 与公开类型

- [索引](../tool/klib.mjs)在装载时检查模块身份、规则、结构表、命名声明和跨包引用。相同归档只装一次。FIR 复用相同的不可变记录，分别保留来源、调用规则和品牌。新版引用附带类型表摘要，深层类型变化也会使旧引用失效。只有旧摘要的历史引用仍按原规则读取。
- npm 声明的身份包含包名、版本、包内路径和声明名。别名、安装目录和行号不参与身份。KLIB 中的定义引用会重定位到所属模块。消费端移走生产者源码、JS 和 TS 声明之后，仍能解析具名递归类型、字面量重载、私有类成员和 `unique symbol` 的品牌。两个同形但品牌不同的 `Id` 不能互传。
- 只有类型检查可以只读 KLIB。实际链接和运行仍需要 JS 依赖。公开 TS 签名能指向 npm 原始类型时，优先保留 `import("models").Book`。无法还原的远端成员保留 `unknown` 或报告缺少原声明，避免伪造身份。
- ESM 顶层属性按 Kotlin 的 `get()`、`set(value)` 对象导出。类属性和 CommonJS 命名空间保留原有访问方式。类方法支持 `@JsSignature`。顶层可变参数在 ESM 和 CommonJS 公共入口收集，内部仍使用 Kotlin 数组。会改变 Kotlin 虚方法分派的剩余参数包装会被拒绝。

单个实现可以通过 TS 调用签名集合描述多条结构重载。TS、Kotlin 和运行时应选择相同的结果。用例见[结构重载测试](../integration/interop.test.mjs)。

```kotlin
@JsExport
@JsSignature("""
    {
        (row: {id: number}): {value: number}
        (row: {title: string}): {value: string}
    }
""")
fun readField(row: dynamic): jsinfer =
    js("({value:row.id == null ? row.title : row.id})")
```

同一组重载必须共用 Kotlin 参数个数和 JS 剩余参数位置。函数作者负责实现分派。不同 Kotlin 实现仍需要不同的 JS 导出名。带有任意可执行语句或其他声明的签名会被拒绝。

## 自动导出与对象构造

```kotlin
package catalog

import dev.kjs.JsIgnore
import dev.kjs.jsObject

fun book(title: String) = jsObject(
    "title" to title,
    "meta" to jsObject("rank" to 3)
)

@JsIgnore fun helper() = "local"
```

[默认导出与主动隐藏](typescript-exports.md#默认导出与主动隐藏)覆盖当前模块中可导出的 Kotlin 公有声明。`book` 直接出现在 JS 和 TS 入口，`helper` 对 Kotlin 仍然公开。使用 `@file:dev.kjs.JsIgnore` 可以让整个文件仅保留显式导出。

`dev.kjs.jsObject` 的语义是创建无原型字典，按从左到右的顺序求值，重复键以最后一次写入为准。编译器只优化该内置函数和标准库 `to` 的组合，保留任意用户工厂的副作用。[IR 转换](../compiler/fir/ObjectLiterals.kt)按文件和有序键列表复用私有 `@JsFun` 模板。键按 UTF-16 码元转义，值作为独立的 IR 参数各求值一次。Kotlin 的 JS AST 内联器生成字面量并保留值表达式的源码位置。名为 `__proto__` 的数据属性用下标写入，避免触发原型设置。计算键、展开和自定义 Pair 构造保留常规实现，推断仍遵守本环境的回退规则。KVUE 自己的 `jso` 沿用原实现。

## 模块与 Vue 插件

`platform` 选择对应的 TypeScript 条件，采用 npm 声明的条件顺序。Node 和 Bun 的入口分别验证，CommonJS 的合成导入按 require 解析。同一个 Kotlin 环境的多个平台若解析出不同的 JS 入口，诊断会列出冲突路径。可将它们拆成两个环境。kjs 还会为按需导入的非 const 枚举、可调用对象、字符串索引和显式导入的平台全局对象建立类型视图。详见[透明导入](transparent-imports.md)。

[插件协议](binding-plugins.md)允许多个插件贡献重载。K2 按调用点选择候选，IR 只使用选中候选的适配器。示例适配器处理泛型 Props 和事件、具名模型、作用域插槽和公开实例。模板的运行和生命周期仍由 Vue 和 KVUE 管理。详见[真实构建和 SSR 测试](../integration/bindings.test.mjs)。

## 同步迭代与 KMP 集合

`Iterator<T>`、`Iterable<T>`、`IterableIterator<T>` 分别投影为 `kotlin.js.JsIterator<T>`、`JsIterable<T>`、`JsIterableIterator<T>`。这些视图覆盖按需拉取元素的协议。JS 生成器的额外输入和自定义完成值需要更具体的契约。

| 方向 | 入口 | 行为 |
| --- | --- | --- |
| JS → Kotlin | `for (x in source)`、`asKotlinIterator()`、`asKotlinSequence()` | 惰性拉取，重复 `hasNext()` 不多消费元素 |
| JS → Kotlin | `source.useElements { it.next() }`、`cursor.useIterator { ... }` | 提前返回或抛错后调用可用的 JS `return()`。正常耗尽不会再关闭 |
| Kotlin → JS | `iterator.asJsIterator { ... }` | 支持 `next()`、`return()` 及 `Symbol.iterator`，结束钩子最多执行一次 |
| Kotlin → JS | `sequence.asJsIterable { ... }` | 每次迭代向序列请求游标。一次性序列继续遵守其消费限制 |
| Kotlin → JS | `list.asJsIterable()` | 支持原生协议时复用对象，其他实现使用惰性适配器 |

普通 Kotlin `for` 的 `break` 不会自动执行 JS IteratorClose。持有资源时使用作用域入口。JS `for…of` 提前退出会触发迭代器的 `return()`。如果 Kotlin 侧持有外部资源，请显式提供关闭钩子。Kotlin `Iterator` 本身没有通用的关闭方法。

使用实验性集合视图类型时按 Kotlin 提示添加 `@OptIn(kotlin.js.ExperimentalJsCollectionsApi::class)`。[集合探针](../tool/Interop.kt)提供 `nativeArrayOrNull()`、`nativeMapOrNull()` 和 `nativeSetOrNull()` 以及反向的 `kotlinListOrNull()`、`kotlinMapOrNull()` 和 `kotlinSetOrNull()`。KMP 接口不保证原生存储。已知 kjs 容器能共享实例，普通委托集合需要显式视图或复制。反向探针不会把普通 JS 容器强转为 Kotlin 集合。Map 和 Set 的原生探针使用当前 realm 的构造器。跨 iframe 实例请显式适配。

[旧版 KLIB 对照](../integration/stdlib-abi.test.mjs)验证 Kotlin 标准库编译的函数能修改来自 kjs 的列表、Map 和 Set。显式 ABI 冲突会在链接前报错。旧库依赖的抽象父类层级若已变化会收到警告。

## 基础值的转换决策

| Kotlin 和 JS | 验证结论 |
| --- | --- |
| Pair 和元组 | 显式导出的 `Pair` 有 `first`、`second`，不具备数组身份。作为 `Any` 传递时不要依赖公开字段。已有剩余参数桥可以从二元组构造 Pair |
| Regex 和 RegExp | Kotlin `matches` 要求整体匹配，JS `test` 默认允许子串。还要考虑 flags 和 `lastIndex`。保持各自对象 |
| Throwable 和 Error | Kotlin 异常可作为 JS Error，当前运行时能识别 JS Error。任意拒绝值仍由 Promise 适配器处理 |
| KClass 和构造器 | `Book::class.js` 取得原构造器。保留 KClass 承载的 Kotlin 类型信息 |
| Long 和 BigInt | 用十进制文本可无损交换有符号 64 位范围内的数。Kotlin 加法按 64 位溢出，JS BigInt 需要显式 `BigInt.asIntN(64, value)` 才有同样结果。禁止借道 JS number 丢失精度 |

这五组结论来自[运行时对照](../integration/interop.test.mjs)，没有开启全局隐式转换。

## 共享标准库与成员裁剪

共享运行时要求同一物理模块。依赖树里另一份同版本的模块也会创建不同的类和单例。发现活动的 Kotlin 包引用另一份标准库时，诊断给出两侧清单和版本。常驻链接缓存随运行时内容变化失效，损坏的替换不会覆盖当前产物。可用的新版本进入新编译会话，普通 Kotlin 编辑继续复用 FIR 和 IR。

[测量脚本](../scripts/bench-runtime-members.mjs)在临时副本里给 KVUE 书架增加 `ArrayList`、`HashMap`、`Regex.find` 和 `toLongOrNull` 调用。两组均使用 Kotlin 2.5.0 和 Vite 8。字节数只包含压缩后的 JS，gzip 按每个块分别计算。成员统计来自关闭压缩后的同一构建，排除构造器。以下是历史对照。当前脚本对比同一外部运行时的按模块和按文件输出。

| 模式 | JS 字节 | gzip 字节 | ArrayList | HashMap | Long | Regex |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Kotlin 整程序 DCE | 173,968 | 53,641 | 21 | 21 | 6 | 6 |
| 共享标准库 | 290,854 | 75,345 | 38 | 26 | 54 | 22 |

共享版多 21,704 gzip 字节。四个类中分别有 5、3、48、12 个成员未发现静态名称引用。动态键、原型分派和后载入的 npm 包都可能访问它们。本轮保留共享 ABI，未启用基于成员名搜索的删除。该对照增加了测试路径，不能与[原书架的体积数据](../benchmarks/kvue-stdlib.md)直接比较。

## 可选属性与省略实参

[回归用例](../integration/interop.test.mjs)在 JS 调用 Kotlin 后再回调原宿主，检查接收者、`arguments.length`、`Object.hasOwn`、默认值、泛型传递和 JSON。

| 输入 | 自有字段 | 回调参数个数 | 采用 JS 默认值 | JSON |
| --- | --- | ---: | --- | --- |
| `{}` | 无 | 0 | 是 | `{}` |
| `{title: undefined}` | 有 | 1 | 是 | `{}` |
| `{title: null}` | 有 | 1 | 否 | `{"title":null}` |
| `{title: ""}` | 有 | 1 | 否 | `{"title":""}` |

需要区分省略与显式传入时，在读取默认值前检查原对象的自有字段，再按原参数数量调用。默认参数已经生效时，两者都读到默认值。序列化为 JSON 后也无法从对象中找回值为 `undefined` 的字段。Kotlin 的可空类型本身不能表示字段存在性。
