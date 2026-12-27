# kjs 原生集合与对象

[同步迭代和 KMP 集合](interop-round.md#同步迭代与-kmp-集合)说明 JS 游标、提前退出、集合实例共享和显式适配。

## 封闭记录与开放字典

用 `jsObject` 表示字段由构造表达式确定的记录。需要追加 HTTP 头这类运行时键时，用 `jsDictionary` 显式声明值类型。

```kotlin
val headers = dev.kjs.jsDictionary("Accept" to "application/json")
val accept: String = headers.Accept
headers["Content-Type"] = accept
headers[requestKey] = "1"
val optional: String? = headers[otherKey]
val counts = dev.kjs.jsDictionary<Int>()
```

构造器创建无原型的 JS 对象。所有键都可通过字符串下标读写。初始化中能确定的标识符键还提供点访问和补全，`get`、`set` 留给下标操作。指定相同键多次时，以最后一次写入为准。空字典需要显式指定值类型。

动态键读取可能得到 `undefined`，可通过 JS 的 `Object.hasOwn` 判断键是否存在。赋值为 `undefined` 会留下键。生成的 TS 声明包含可写的字符串索引和已知字段。

初始化完成后，写入只改变运行时对象。即使直接写入字面量键，也不把它提升为所有别名都能保证存在的成员。条件分支、传给外部函数和回调时保持同一套规则。需要保证存在的字段应在初始化时给出。

## 平台二进制类型

浏览器工程中可以把 `org.khronos.webgl.Uint8Array` 直接传给 TS 函数或 `jsObject`。视图、偏移量和底层缓冲区都沿用原始 JS 值。

```kotlin
fun options(bytes: org.khronos.webgl.Uint8Array) =
    dev.kjs.jsObject("bytes" to bytes.subarray(1, 4), "buffer" to bytes.buffer)
```

首批类型包括 `ArrayBuffer`、`DataView`、`Int8Array`、`Uint8Array`、`Uint8ClampedArray`、`Int16Array`、`Uint16Array`、`Int32Array`、`Uint32Array`、`Float32Array` 和 `Float64Array`。Kotlin 侧需要对应的外部库声明，TS 侧识别标准库符号。对外签名将视图的缓冲区限定为 `ArrayBuffer`。没有为 `SharedArrayBuffer`、BigInt 视图或 Node 的 `Buffer` 建立等价关系。

浏览器平台包含 Kotlin DOM 依赖。Node 和只启用 Kotlin + ES 的工程虽可在 TS 中使用这些类型，默认没有相应的 Kotlin 声明。消费缺少声明的返回值时会在调用处报告缺库。见[二进制类型集成测试](../integration/binary-views.test.mjs)。

### 其他平台类型的范围

下表记录 kjs 双向类型映射的范围。已有 Kotlin 库声明或按需 TS 模块投影可以单独使用，两侧的声明身份仍需逐项核验。

| 后续批次 | 类型 | 当前范围 |
| --- | --- | --- |
| 浏览器交互 | DOM 事件、Fetch、Headers、RequestInit | 可使用平台声明或 TS 投影。还需统一回调接收者、请求初始化对象和可选字段。 |
| 浏览器数据 | Blob、File、FormData、URL | 尚无专用双向映射。需区分浏览器对象与 Node 中同名的接口。 |
| ES 内建对象 | Date、RegExp | Kotlin/JS 已提供 API，kjs 尚未统一 TS 参数、返回值及声明导出。 |
| Web Crypto | Crypto、SubtleCrypto、CryptoKey | 本轮仅覆盖通用二进制参数，其他接口与算法参数记录仍按原有声明处理。 |

## 运行时选择

Kotlin 2.5.0 的 ES2015 和 ES2020 ESM 输出统一使用 `@evil-kt/stdlib` 提供的 `kjs-js-collections-v2`。按文件和按模块输出的业务代码使用同一组构造器。Kotlin 2.4.21 和 ES5 继续使用上游实现。没有 `kotlin` 平台时不注入标准库。

### 重建与升级

1. `npm run test:array:probe` 用未修改的 Kotlin 2.5.0 运行 [NativeArrayList](../experiments/native-array/NativeArrayList.kt)。原始产物已有 `class NativeArrayList extends Array` 和 Kotlin 接口元数据。原始 `is Array<*>` 返回 true，原生 `slice` 遵循子类的 species，因此需要调整平台实现。
2. `npm run build:cli` 后运行 `node scripts/prepare-stdlib.mjs`。[构建器](../src/native-stdlib.ts)按 [sources.json](../compiler/stdlib/sources.json) 拉取 Maven Central 的 JS 源码归档和 JetBrains/kotlin 对应 tag 下的 40 个文件，逐个验证 SHA-256。只需 Node 和受管 JRE。`npm run pack:npm` 将 KLIB、共享 ESM、按文件入口和声明放进独立的 `@evil-kt/stdlib` 构件，CLI 锁定版本和摘要。源码缓存可通过 `KJS_CACHE` 定位。
3. `npm run pack:stdlib` 从该 KLIB 生成 ESM、按文件适配器、声明与校验清单。`npm run pack:klib` 更新独立 npm 示例的三份 vendor 归档。编译器、补丁或布局变化后须同步更新。运行 `npm run test:stdlib`、`npm run test:array`、`npm run test:collections`、`npm run test:objects` 和 `npm run test:files`。
4. 升级时对照上游 `libraries/stdlib/build.gradle.kts`、JS KLIB 的 `default/manifest` 和 `default/ir/strings.knt`。核对编译选项、语言特性、文件数量和源集布局，更新源码锁、路径和补丁。2.5.0 有 430 个文件，四个源集。Maven 源码包缺少 web 与非 JVM 共享源码和部分内建声明，且提供了 JVM 版本的 Enum。必须恢复原始路径顺序，防止 Long 的首次使用早于类初始化。保留打包器的初始化检查。
5. 二进制契约改变时提升 `abi`。编译时将 `kjs_stdlib_abi` 写进生产者 KLIB，消费端在链接前校验。标准库还携带输入摘要 `kjs_stdlib_source`，源码和编译器变化会使库路径、标记库、编译指纹和常驻会话失效。共享包校验每份产物的完整性。

[双包打包脚本](../scripts/klib.mjs)默认复用 kjs 的共享标准库。在纯 TS 兼容测试中，脚本会在生产者各自安装 CLI 和独立标准库之后，检查两份标准库 KLIB 逐字节一致。Kotlin 消费示例安装 CLI 及两个业务包，在最终链接时使用 CLI 解析的标准库。TypeScript 消费示例直接安装共享运行时和两个业务包。两种消费方式需要的文件不同。

`0.32.0-collections.1` 替换五个集合实现，移除三个旧的内部哈希存储文件，加入键与迭代支持、JS 访问函数和工厂标记。四个源集合计仍为 430 个文件。编译器使用按内容隔离的 KLIB 缓存，重新打包时只替换发布目录中的文件，正在运行的编译器可继续读原来的 KLIB。

### 兼容范围

[旧 KLIB 测试](../integration/stdlib-abi.test.mjs)用原版 KLIB 独立编译上游，实际验证了 `List` 接口、直接调用、内联工厂、类型判断、继承与 `modCount`，以及通过 `MutableMap`、`MutableSet` 操作旧包创建的实例。三个新的原生基类分别是 JS Array、Map 和 Set。依赖 `AbstractMutableList`、`AbstractMutableMap` 或 `AbstractMutableSet` 父类的旧代码可能失效。无 ABI 声明的传统 KLIB 在同一文件包含相关类型名称时会收到带模块名和路径的提示。这是保守的兼容性提示，可能误报或漏报。

从 `kjs-js-array-v1` 升级时，应一起更新 CLI、IDEA 插件和使用中的共享标准库，并重新编译注明旧 ABI 的依赖。即使 npm 包名和 Kotlin 版本都相同，旧 KLIB 或运行时也会在链接前被拒绝。仓库中的两个独立 npm 包可用 `npm run pack:klib` 同步重建。

## ArrayList 的边界

[JS actual](../compiler/stdlib/ArrayList.kt) 保留上游公共 expect，直接使用数组下标和 length。无需修改 JS 后端。复用 AbstractList 的范围检查、结构相等与哈希，迭代器和子列表按根列表的修改计数做检查。使用 `Object.freeze` 封住 `buildList` 返回的实例，Kotlin 修改方法报告 `UnsupportedOperationException`。普通 `List` 只约束 Kotlin 调用方。普通可变列表的两种 JS 视图均返回自身。

- `arrayListOf`、`mutableListOf` 及相应集合构造器保留原生数组身份。`emptyList`、子列表及自定义 List 没有这种承诺。
- Kotlin `add` 返回 Boolean，JS `push` 返回长度。Kotlin `indexOf`、`contains` 使用结构相等，JS 的对象比较遵循原生引用规则。原型上的 map、slice、filter 和 splice 使用 Array species。
- Kotlin 的结构修改更新修改计数，外部直接赋值、length、splice 和 delete 可以绕开计数及泛型检查。迭代按当前长度读取，空洞对应 JS undefined。索引越过当前 length 时 Kotlin 仍抛越界异常。接收外部可变数组时须遵守元素类型约束。
- [数组集成测试](../integration/native-array.test.mjs) 对照纯 JS 的原值路径和代理路径，检查 Vue 通知序列。直接写入原值不会自动通知已创建的代理。`npm run test:array` 还用固定随机种子执行 50,000 步混合操作，逐步核对 JS 模型、Kotlin 返回值、迭代结果和结构哈希，再向 160,000 个元素的列表插入自身，核对边界和清空后的旧引用。

### 静态数组类型

Kotlin 的 `Array<T>` 可以写入已有位置，长度固定。TS 的 `T[]` 还允许 `push`、`splice` 和改写 `length`。因此即使函数体目前只读，kjs 也按声明允许的操作检查实参。

| Kotlin 端的值 | TS 接受 `readonly T[]` | TS 接受 `T[]` |
| --- | --- | --- |
| 已保存的 `Array<T>`，包括函数形参和属性 | 检查元素能否读取 | 拒绝改变长度的通道 |
| `Array<out T>`、`ArrayList<out T>`、`JsReadonlyArray<T>` | 检查元素能否读取 | 拒绝 |
| 原生 `ArrayList<T>`、`JsArray<T>`、保留来源的 TS `T[]` | 检查元素能否读取 | 还要检查 JS 写回的任意元素是否安全 |
| `List<T>`、`MutableList<T>`、`Any` | 单看接口无法证明原生存储 | 不做隐式转换。透传给 TS any 或无约束 identity 时保持原值 |

```kotlin
// first<T>(xs: readonly T[]): T，append(xs: string[]): number
val saved = arrayOf("one")
val same = identity(saved)
same[0] = "two"                // 保留 Kotlin 写入和引用身份
val name: String = first(saved)
append(saved)                  // TS2345，Kotlin Array 长度固定
append(arrayListOf("one"))     // 允许，JS 可以改变长度
```

当 `input()` 的 TS 返回类型为 `string[]` 时，`val xs = input()` 和 `identity(xs)` 保留可变长度的来源。显式收窄为普通 Kotlin `Array<String>` 或与定长数组合并分支时，只保证定长数组的操作。直接作为实参的 `arrayOf("one")` 允许按上下文作为新建的数组字面量使用。此时调用方尚未保存数组引用。该规则也保留了依赖字面量键的推断。

`readonly` 只限制数组本身，行对象的 `var` 仍能通过相同引用写回。`ArrayList<Book>` 不能接受 JS 插入无 Kotlin 原型的同形记录。`ArrayList<Int>` 也不能接收任意 JS `number`。这些规则在前端检查，不复制数组、不包装 JS 对象。`any`、`dynamic`、不安全强转和违反声明的 JS 实现仍可绕过检查。

运行 `npm run test:array` 可复测[数组传参、泛型、重载、赋值与回退](../integration/array-boundary.test.mjs)和[原生互操作](../benchmarks/native-interop/README.md)。

## 原生 Map 与 Set

运行 `npm run demo:collections` 查看[书架索引](../examples/native-collections)。[HashMap](../compiler/stdlib/HashMap.kt) 继承 JS Map，[HashSet](../compiler/stdlib/HashSet.kt) 继承 JS Set。两个 LinkedHash 实现再分别继承对应的 Hash 实现。键、值、长度和迭代顺序以原生集合为准。JS 可以直接用 `instanceof`、`for…of`、`forEach` 和标准原型方法。普通 JS 对象和 `Record<string, T>` 仍使用属性访问。

| 入口 | Kotlin 看到的行为 | JS 看到的行为 |
| --- | --- | --- |
| 新建 | `initialCapacity` 为容量提示。构造时验证容量和加载因子 | 空集合 `size === 0` |
| 写入 Map | `put` 返回旧值，原先没有该键时返回 `null` | `set` 返回同一对象，可以链式调用 |
| 写入 Set | `add` 返回是否新增 | `add` 返回同一对象 |
| 查找缺键 | Kotlin Map 返回 `null`，`containsKey` 为 false | `get` 返回 `undefined`，`has` 为 false |
| 已存 `undefined` 或 `null` | `containsKey` 为 true。Kotlin 的可空检查会把两者都视为空值 | `has` 为 true，`get` 保留原值，能用 `===` 区分 |
| 删除 | Map 的 `remove` 返回旧值，Set 的 `remove` 返回 Boolean | 两者的 `delete` 均返回 boolean |
| 遍历 | `keys`、`values`、`entries` 是可写回原集合的视图。`iterator.remove()` 与 `entry.setValue()` 修改原值 | 依插入顺序遍历。更新已有键保留位置，删除再插入移到末尾 |

### 键的相等性

两侧都使用原生存储，`NaN` 匹配自身，`+0` 和 `-0` 合并为一个键。后者与 Kotlin 装箱浮点的结构相等规则有差异。`null` 和 JS `undefined` 可以是两个不同的键。

```kotlin
data class Key(val id: Int)
val first = Key(1)
val other = Key(1)
val map = hashMapOf(first to "one")
check(map[other] == "one")
check(!map.asDynamic().has(other)) // JS 按引用查找
```

Kotlin 查找优先使用同一引用。在原生查找未命中时，带结构相等能力的对象再按 [Kotlin 哈希索引](../compiler/stdlib/NativeKeys.kt)查找。索引按需创建，只存键引用。Kotlin 增删会维护索引，普通 JS 结构修改使索引失效，下一次结构查找可能需要扫描全部键。JS 直接调用 `set` 或 `add` 不会执行 Kotlin 的 `hashCode` 或 `equals`。

JS 可以放入多个 Kotlin 结构相等的对象。Kotlin 优先匹配传入的原引用，传入新的等值对象时取插入顺序中的第一个匹配项。集合相等检查会匹配重复次数。不同对象的哈希值相同也不会导致误判。用作键的对象在集合中应保持哈希和相等性稳定。

### 可变性与类型检查

| 来源 | 传给 TS | TS 返回到 Kotlin |
| --- | --- | --- |
| `HashMap`、`LinkedHashMap`、`mutableMapOf` 等已知可变存储 | `Map<K, V>` 或 `ReadonlyMap<K, V>` | 原生 `Map` 对应 `JsMap`，`ReadonlyMap` 对应 `JsReadonlyMap` |
| `HashSet`、`LinkedHashSet`、`mutableSetOf` 等已知可变存储 | `Set<E>` 或 `ReadonlySet<E>` | 原生 `Set` 对应 `JsSet`，`ReadonlySet` 对应 `JsReadonlySet` |
| `mapOf`、`setOf`、空集合及构建器结果 | 只读 API | 返回值可查询和遍历，不能写入 |
| 普通 Map / Set 接口、委托实现、`map.keys` | 静态类型不能证明原生存储。可显式使用对应 JS 视图 | 原生 JS 实例不会自动获得 Kotlin `HashMap` 或 `HashSet` 的类身份 |

在 [FIR](../compiler/fir/NativeCollections.kt) 中，`JsNativeStorage` 标记记录标准工厂的返回保证。推断变量、泛型传递和 KLIB 可以保留该保证。显式改写为未标注接口，或与未知实现合并分支后，需要重新证明来源。可变参数还要求外部写入安全。`MutableMap<String, Int>` 不允许传给能写入任意小数的 `Map<string, number>`。要求可写的结构行不能接受只实现了只读属性的 Kotlin 数据类。

普通 Kotlin 对象的集合属性和嵌套集合也按写入方向判断。`ReadonlyMap<string, Set<string>>` 允许调用已有 Set 的 `add`。若 Kotlin 存放的是 `MutableSet<String>`，传给 `Map<string, Set<string>>` 可能使 JS 写入一个缺少 Kotlin 方法的普通 Set，会被拒绝。导出函数的 `.d.mts` 同时保留 Kotlin 集合类型和原生 JS API，下游可以直接调用 `get("kt")?.add("book")`，但不能用普通 `new Set()` 替换这个 Kotlin 实例。

Kotlin 对普通 JS 集合使用[直接访问函数](../compiler/stdlib/JsCollections.kt)，支持下标、`has`、`delete`、`size`、`forEach` 和遍历。`asJsMapView()`、`asJsSetView()` 及它们的只读版本在 kjs 原生集合上返回自身。其他 Kotlin 集合实现仍按其自身的视图契约工作，不能据此假设原生内部存储。

`mapOf` 和 `setOf` 提供静态只读接口。`buildMap`、`buildSet` 和空集合还会阻止经由常规 Kotlin 或 JS 方法的写入。直接借用 `Map.prototype.set.call` 或 `Set.prototype.add.call` 操作内部槽能绕过子类的保护、索引失效和修改计数。直接修改不受信任的 JS 对象无法靠类型系统隔离。

### 验证入口

- `npm run test:collections` 执行[两万次混合操作和十万个结构键的碰撞测试](../integration/native-maps.test.mjs)，检查三种链接模式、相等性与哈希、只读构建器和 Vue 代理。另测[TS 双向调用与 KLIB](../integration/collection-types.test.mjs)、[Kotlin 调用 Vue](../integration/native/VueCollections.kt)、[Vite 与常驻更新](../integration/collection-vite.test.mjs)。
- `npm run test:idea:collections` 验证 Kotlin 侧的行字段、原生方法、只读补全、错误与撤销。`npm run test:idea:live` 验证未保存的导出从可写变为只读时，IDEA 的 TS 检查会跟随变更。

## 本地 Kotlin 类

启用 kjs 编译器插件时，普通类和 data class 的公开实例属性沿用源码名称。显式 `@JsName` 优先。模块[默认导出](typescript-exports.md#默认导出与主动隐藏)可见的公共声明。编译器生成 Kotlin 的正常访问器，普通公开字段可枚举。自定义 getter、setter、受限 setter、委托属性和可覆盖属性通过原型访问器工作。私有及委托存储不参与正常枚举或 JSON。不可枚举不提供安全隔离。直接存储的 val 禁止 JS 普通赋值。见 [对象测试](../integration/native-object.test.mjs)。

普通方法沿用 Kotlin 默认命名，重载、继承及 `constructor`、`toString` 等运行时名称可能冲突。需要公开方法时显式指定 `@JsName` 或导出类。保留原型和构造校验，复制或反序列化出同形 JSON 不能获得 Kotlin 类身份、copy 或结构相等。真正只需要无原型数据时可继续用 `jso`，本轮暂缓新增 `@JsObject`。
