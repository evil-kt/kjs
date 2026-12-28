# 给 Kotlin/JS 库添加可选的 kjs 注解

库作者可以在原函数上标注 TypeScript 调用签名。Gradle / KMP 看到的 Kotlin 声明保持原样。启用 kjs 投影后，CLI 和 IDEA 从 KLIB 的函数符号读取注解，在调用点推断返回值。

Maven 根坐标为 `com.evil-kt.kjs:kjs-annotations`，仅提供 Kotlin/JS 变体。kjs 0.0.5 对应注解 0.0.1。从 0.0.6 起，注解与 kjs 使用相同版本。kjs 应用无需安装额外的注解 npm 包。

## 在库中接入

开发版可在 kjs 仓库根目录运行 `npm ci --ignore-scripts` 和 `npm run pack:maven`。将环境变量 `KJS_ANNOTATIONS_REPO` 指向生成的 `release/maven/repository` 绝对路径。使用已发布版本时只需 `mavenCentral()`。

```kotlin
repositories {
    providers.environmentVariable("KJS_ANNOTATIONS_REPO").orNull?.let { repo ->
        maven {
            url = uri(repo)
            content { includeGroup("com.evil-kt.kjs") }
        }
    }
    mavenCentral()
}
kotlin {
    sourceSets.jsMain.dependencies {
        api("com.evil-kt.kjs:kjs-annotations:0.0.7")
    }
}
```

在 KVUE 的 `jso` 声明上添加一行，保留原有参数、返回类型和实现。

```diff
+@dev.kjs.JsSignature("<const E extends readonly (readonly [any, unknown])[]>(...entries: E): string extends E[number][0] ? any : E[number][0] extends string ? { [P in E[number] as P[0]]: P[1] } : any")
 fun jso(vararg pairs: Pair<dynamic, dynamic>): dynamic {
```

Kotlin 2.3.21 的 Gradle 插件会对 JS 目标的 `compileOnly` 发出不支持警告。本例用 `api` 暴露轻量注解依赖。注解 KLIB 只依赖 Kotlin/JS 标准库。

## 两种消费方式

```kotlin
import com.IceCreamQAQ.KVUE.`fun`.jso as record

val book = record("title" to "KVUE", "info" to record("page" to 7))
val page: Int = book.info.page
```

| 消费环境 | `book.info.page` | `book.info.email` |
| --- | --- | --- |
| 普通 Kotlin/JS 或未标注的 KVUE | `dynamic` | 编译时允许 |
| 启用投影的 kjs 和配套 IDEA 插件，使用已标注的 KLIB | `Int`，赋给 `String` 会报错 | 未解析的字段 |

- **Maven** 提供注解 KLIB 和常规业务 KLIB。普通 Kotlin/JS 不需要 kjs 插件或 `jsinfer`。
- **npm** 可以只带原有业务 KLIB。kjs 默认把[同一份注解源码](../../tool/annotations/Annotations.kt)和内置库一起编译。Maven 坐标和 KLIB 内部名称分别管理。若依赖已带模块 `dev.kjs:kjs-annotations`，则复用其定义，避免重复声明。
- **运行时** 仍调用原始函数。注解不会改变 `js("{}")` 的对象原型、复制字段或验证实际返回值。类型签名由库作者保证。

上面的条件类型只为已知的字符串键构造字段。`record(*arrayOf("x" to 2, "y" to true))` 可以推断出 `x: Int` 和 `y: Boolean`。运行时才确定的键、数字键和无法映射成 Kotlin 成员名的键（如 `data-id`）保留 `dynamic`。单独展开无法映射的 `Array<Pair<*, *>>` 时，继续由 Kotlin 检查参数。可映射的数组仍按签名检查元素类型。显式把调用结果存为 `dynamic` 也会丢失投影。

内联书写的 `@JsSignature` 只细化 `dynamic` 和 `jsinfer` 返回值。kjs 按已解析声明识别它，支持别名和重载。普通 KMP 生产的 KLIB 仅携带签名字符串，首次使用时由 TypeScript 解析规则，后续调用可在 JVM 本地求值或命中缓存。kjs 自己生产的库还可以[保存规则和投影索引](../../docs/klib-projections.md)。

`@JsIgnore` 控制 kjs 编译当前模块时的自动 JS 导出。它不改变 Kotlin 可见性，也不会撤回其他工具已发布的 JS 导出。这些注解均保留 `dev.kjs` 包名和 `BINARY` 保留策略。`jsinfer`、`@JsView`、内部导出标记和运行时函数留在 kjs。

### 引用已有的 TS 函数

0.0.6 开始，`@JsSignature("typeof import('sample-lib').show")` 可以显式关联 npm 具名函数，保留已安装声明中的重载和条件类型。这种引用也可用于具体 Kotlin 返回类型。声明提供者负责实际实现与外部签名相符。kjs 在调用点细化类型，函数仍由 Kotlin 执行。只接受包名、可选子路径和单个导出名。Kotlin 形参、可见性与调用上下文仍有效。外部签名的 JS 导出暂不适配可变参数。

## 用 @KjsInline 消除单引用包装

从 0.0.6 起，Gradle 库可以将以下声明编译为普通 KLIB。

```kotlin
external interface NativeRef<T> { var value: T }

@dev.kjs.KjsInline
class Handle<T>(val raw: NativeRef<T>) {
    var value: T
        get() = raw.value
        set(input) { raw.value = input }
    operator fun getValue(owner: Any?, key: kotlin.reflect.KProperty<*>): T = value
    operator fun setValue(owner: Any?, key: kotlin.reflect.KProperty<*>, input: T) { value = input }
}
```

普通 Kotlin/JS 保留构造函数、字段和对象身份。kjs 在应用链接时读取 KLIB 的注解和函数体，`Handle(native)` 直接返回 `native`，`handle.value` 转为原生字段访问。委托读写、泛型容器及 `Any` 传递共享同一个引用。Kotlin 前端仍按 `Handle<T>` 检查。此转换不生成 TypeScript 类型声明，也不重写源 KLIB。

原型只支持顶层 final 类和单参数构造函数。唯一存储是不可变、非空的 external 引用。访问器和成员必须直接转发，次构造可以通过外部工厂创建引用。带额外状态、普通初始化块、伴生对象、JS 类导出或无法转发的方法会在 kjs 链接时报错。

如 KVUE 的 `ReadRef` 一样，存储字段也可放在有相同注解的 abstract 基类中。`@KjsInline(boxedInit = true)` 明确声明基类初始化块只服务于包装对象，例如对 `this` 调用 `markRaw`。消除包装的路径会跳过整个初始化块。不要把注册订阅等必要副作用放在里面。未标注的子类保留对象和虚调用。已消除子类对基类方法的重写必须等价。

原生对象没有 Kotlin 包装类的运行时身份。请用原生类型谓词做判断。直接针对消除类的 `is`、显式转换和类引用不受支持。经 `Any` 对基类做 `is` 判断只能认出仍有包装的实例。使用 kjs 自动导出编译库本身时，可加 `@JsIgnore` 隐藏包装类。推荐用 Gradle 生成库，再用两种链接方式验证。

在仓库根目录执行 `npm run build:cli && node --test integration/inline-values.test.mjs`。测试删除上游源码后，分别用原版 Kotlin/JS 和 kjs 链接同一份 KLIB，检查对象身份、委托读写和不支持的声明。

## 用 @JsType 指定原生引用的外部类型

在直接对应 npm 类型的 external 声明或 final `@KjsInline` 类上使用二进制注解。以下示例假设 `sample-lib` 导出了 `Cell<T>`，其实例的 `entry` 与 `NativeCell.entry` 一致。

```kotlin
external interface NativeCell<T> { var entry: T }

@dev.kjs.JsType("sample-lib", "Cell", "entry")
@dev.kjs.KjsInline
class CellHandle<T>(val raw: NativeCell<T>) {
    var entry: T
        get() = raw.entry
        set(value) { raw.entry = value }
}
```

kjs 从解析后的类声明读取模块、导出名和类型实参，记录版本和属性的可写性。`CellHandle<Int>` 的直接 JS 边界使用 `import("sample-lib").Cell<number>`。第三个参数可省略，用于指定一元泛型的载荷属性。映射不继承到普通子类，不给同形对象添加身份，也不提供 JS 构造器。库作者负责提供真实的 npm 类型依赖和匹配的实现。用注解可以跟随 KLIB 传递身份，无需每个消费者另装提供声明映射的插件。

### 外部函数返回的具名引用

如果外部函数直接返回原生引用，或在对象字段中返回这种引用，可以复用同一个类。比如给 Vue 的 `Ref<T>` 声明一个带 `@JsType("vue", "Ref", "value")` 的 `Cell<T>`，然后标记两个桥接函数。

```kotlin
@dev.kjs.JsSignature("typeof import('vue').toRef", resultType = Cell::class)
fun propertyRef(row: Any, key: String): dynamic = api.toRef(row, key)

@dev.kjs.JsSignature("typeof import('vue').toRefs", resultType = Cell::class)
fun propertyRefs(row: Any): dynamic = api.toRefs(row)
```

`resultType` 用于指向外部函数的 `typeof import` 签名，返回声明为 `dynamic` 或 `jsinfer`。默认模式下，TS 先在当前工程确认导出符号和载荷类型，再由 FIR 恢复对应的一元 Kotlin 类。相同调用在当前环境复用缓存。普通的 `{ value: T }` 不获得引用身份。只读适配器可指定载荷为 `val` 的类，导出 `Readonly<import("vue").Ref<T>>`。此标记只影响类型，库还需在运行时提供相同的访问约束。

若适配器还禁止替换最外层记录的字段，可在指定载荷类的同时使用 `readonlyKeys = true`。字段自身与字段内的载荷分别控制写权限。

## 可逆的代理视图

对确实能从代理取回原对象的库，可以用同一组名标记一元投影和逆操作。

```kotlin
@dev.kjs.JsProjection("vue.proxy")
@dev.kjs.JsSignature("typeof import('vue').reactive")
fun <T : Any> proxy(input: T): T = api.reactive(input)

@dev.kjs.JsProjection("vue.proxy", restore = true)
fun <T> original(input: T): T = api.toRaw(input)
```

FIR 在推导代理表达式时保留输入类型。若代理读出的字段已经解包，`original(proxy(row))` 仍按原始 `row` 检查。来源跟随推导出的类型，不会改变同形对象、其他组或普通 Kotlin 调用。逆操作缺少匹配来源时沿用声明的返回类型。显式擦除类型或跨二进制边界时不能依赖本地来源仍存在。两个函数的实际实现和对象身份由库保证。

## 构建与发布

`npm run test:maven` 在 Node 下制包并执行本地验收。见[制包、签名和 Central 发布流程](../../docs/maven-release.md)。

## 验证

在仓库根目录执行 `npm run build:cli && node --test integration/annotations.test.mjs`。[回归用例](../../integration/annotations.test.mjs)用普通 Kotlin/JS 编译器生成无投影索引的上游 KLIB，分别检查内置注解和显式注解依赖、嵌套属性、泛型传递、错键、同名重载、导出声明和执行结果。

KVUE v0.0.2 副本使用 Kotlin 2.3.21 生成 `kvue-runtime-js` 和 `kvui-js`。Gradle 与本地 npm 工程分别消费相同字节的两个 KLIB，两端生成的 `BookBadge` 代码一致，均在 Node 输出 `BOOK KVUE 7`。在[示例](../../examples/kvue-jso/README.md)副本中移除 `src/Jso.kt`，在 `Profile.kt` 中直接导入 KVUE 的 `jso`，替换本地 npm 归档后运行 `npm run test:idea:jso`。隔离 IDEA 2026.3 的嵌套补全和未保存读写检查通过。公开的 KVUE 0.0.2 与 kjs 0.0.4 未包含这次改动。
