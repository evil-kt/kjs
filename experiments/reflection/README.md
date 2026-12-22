# Kotlin/JS 的模块级反射实验

**已在编译时生成可执行的模块元数据。** 示例里的普通类、data class、接口、object、泛型类都没有标注 `@JsExport`。Kotlin 通过 `Book::class.reflected()` 取描述，JS 通过 ESM 的 `kModuleMetadata.get()` 取得同一份注册表。构造器和成员访问走 Kotlin IR 的真实符号，即使 JS 的字段名和方法名发生改写，也能使用原来的 Kotlin 声明名。

这是独立实验。编译器、运行时、样本和测试均在本目录，不会为已有 kjs 工程自动开启反射。

在下方默认版本的完整实验结束后，运行 `node experiments/reflection/pack.mjs` 生成 `release/kjs-reflection-demo-2.5.0.zip`。解压后运行 `node demo.mjs`，直接查看两种模式的元数据、受控成员访问和独立消费者结果。内含实测的 ES 模块、类型声明、KLIB、JSON、示例源码及体积对照，不需要安装 npm 依赖。

## 运行

需要根项目已经安装 npm 依赖。若 `lib/` 未生成，先在仓库根目录运行 `npm run build:cli`。随后按现有 kjs 工具链选择 JDK 与缓存，在根目录执行以下命令。

```sh
node experiments/reflection/run.mjs
KJS_REFLECT_KOTLIN=2.4.21 node experiments/reflection/run.mjs --quick
node experiments/reflection/combined.mjs
node experiments/reflection/pack.mjs
```

完整测试按同一份模型源码构建五种产物。快速测试只构建带标记的版本和独立的 Kotlin 消费者。默认编译器版本跟随仓库工具链锁定值。首次使用需下载依赖或提供已有的 `KJS_CACHE`。已有完整缓存时可指定 `KJS_OFFLINE=1`。

以 Kotlin 2.5.0 为例，产物在 `.kjs/reflection-2.5.0/marked/out/` 下。

| 文件 | 用途 |
| --- | --- |
| `catalog.mjs` | 启用 JS DCE 后的 ES 模块，包含元数据与分发代码 |
| `catalog.d.mts` | Kotlin/JS 生成的 TypeScript 接口 |
| `catalog.klib` | 包含 Kotlin 声明、IR 以及注册表，可供另一个 Kotlin 编译进程消费 |
| `schema.json` | 测试把模块内部的 JSON 展开后的阅读副本。运行时不读取此文件 |

## 从 JavaScript 使用

在仓库根目录把下列代码保存为 `.mjs` 文件，用 Node 执行。

```js
import { kModuleMetadata } from "./.kjs/reflection-2.5.0/marked/out/catalog.mjs"

const m = kModuleMetadata.get()
const d = m.describe("demo.Book")
console.log(d.properties.map(p => p.name))
const book = m.constructBy("demo.Book", { title: "Metro", note: "gift" })
m.set(book, "copies", 4)
console.log(m.nameOf(book))                         // demo.Book
console.log(m.get(book, "total"))                   // 8
console.log(m.callBy(book, "label", { suffix: "?" })) // book:Metro:4?
console.log(m.call(book, "format(kotlin.Int)", [4])) // int:4

const copy = m.callBy(book, "copy", { copies: 11 })
console.log(m.get(copy, "copies"))                   // 11
console.log(m.get(book, "copies"))                   // 4
```

`kModuleMetadata` 是 Kotlin 导出的顶层 `val`，由 Kotlin/JS 生成 ESM 的 `get()`。重载使用描述中的 `key`，只给有歧义的短名称会报错。命名调用区分未提供的参数与显式 `null`，默认值由编译器正常生成的分支计算。写入走属性 setter，派生属性走 getter。以 `@JsName("describeForJs")` 标记的方法仍以原名 `label` 查找。

## 从 Kotlin 使用

[Consumer.kt](sample/Consumer.kt) 会在新进程里编译。它只拿到一份复制出来的 KLIB，未加载本实验的插件，也没有把库的模型或反射运行时源码加入输入。

```kotlin
val book = checkNotNull(Book::class.reflected())
val item = book.newInstance("Guide")
book.set(item, "copies", 9)
check(book.get(item, "copies") == item.copies)
check(book.call(item, "label", "Kotlin") == "Kotlin:Guide:9!")
```

`ClassView<T>` 保留实例类型。按字符串取属性、调用方法的结果是 `Any?`。还没有实现完整的 `kotlin.reflect` API 或 TS 调用点类型细化。

## 生成方式

1. [编译脚本](run.mjs) 使用现有 `compilePlugin` 编译 K2 插件，把固定的 [运行时](runtime/Runtime.kt) 与 [模型](sample/Models.kt) 放在同一个 Kotlin/JS 模块里。
2. [IR 插件](plugin/ReflectionPlugin.kt) 遍历模块的公开类，在 JS 降级之前填写两个函数的函数体。一个返回版本化的 JSON 常量，另一个按动作编号调用真实的 Kotlin 构造器、getter、setter 和函数。每种允许的默认参数组合保留相应的 IR 调用，未传项在 IR 中留空。
3. [描述提取](plugin/Schema.kt) 保存 Kotlin 全名、种类、可见性、父类型、泛型形参及边界、类型实参及投影、显式可空性、构造器与默认参数、属性读写权限、重载、返回类型和注解。注解支持常量、数组、类引用和枚举。默认表达式与无法静态求值的内容只保留标记。
4. 普通 K2JS 前端将结果写进 KLIB，只需一次前端编译。JS 链接时启用 `-Xir-dce`。没有额外解析 Kotlin 源码、生成项目专用 Kotlin 源文件或对生成的 JS 做文本替换。
5. [验证脚本](verify.mjs) 检查实际导出的类名集合、DCE 标记、KLIB 中的完整 JSON、真实调用和错误行为，以及 TypeScript 6 类型检查。[跨模块测试](consume.mjs) 在不带插件的第二个 Kotlin 进程里编译并运行。

## 体积与 DCE 实测

下列结果来自本机 Node.js 23.11、Kotlin/JS 2.5.0、TypeScript 6.0.3，使用 ES 模块、ES2015 目标和 `-Xir-dce`，未额外压缩 JS 标识符。体积单位为字节，gzip 采用 level 9。实验应用的基线只导出测试用的 `version()`，绝对差值包括拉入的 Kotlin 标准库运行时，不直接代表大型应用的边际成本。

| 模式 | 已登记类 | 动作数 | KLIB | ESM | ESM gzip | 内嵌 JSON |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| off | 0 | 0 | 16,116 | 562 | 281 | 0 |
| schema | 9 | 0 | 19,074 | 32,619 | 3,935 | 24,245 |
| describe | 9 | 0 | 40,725 | 90,769 | 13,289 | 24,247 |
| marked | 9 | 84 | 43,604 | 113,886 | 17,884 | 24,676 |
| all | 11 | 93 | 44,078 | 121,467 | 18,817 | 27,433 |

- **schema** 改用 [Document.kt](schema/Document.kt)，只导出一个 JSON 字符串，读取方式为 `JSON.parse(kModuleMetadata.get())`。原始模型代码可以被 DCE 移除，适合静态分析、文档或只需列出声明的场景。
- **describe** 保留与 marked 相同的模块 API，但不生成调用动作。用它作为对照，可以分开衡量反射运行时和真实模型引用的开销。
- **marked** 只为标注的公开类生成动作。**all** 同时包含未标注的普通类与枚举。动作数包含类引用、实例检查、对象单例、成员访问以及默认值的多条路径。
- 测试给未标记类、私有方法、内部方法和私有类放入了不同的哨兵字符串。仅在 all 中，未标记公开类的方法体被保留且实际调用成功。私有类、私有与内部方法的三个未使用哨兵始终被 DCE 删除。
- 本样本的 Book 实例包含 `title_1`、`copies_1` 等 JS 自有字段，公开方法还可能使用 Kotlin 改写的名称。分发器直接链接真实符号，测试代码没有拼接这些名字。Kotlin 独立消费者得到 `demo.Book/Guide/9/6`，2.4.21 和 2.5.0 均通过。原始数字可在对应版本输出目录的 `results.json` 或 `quick.json` 查看。

建议按模块可选开启。只读元数据单独成档，动态调用按类或成员显式保留，默认关闭全量保活。这样 DCE 仍能处理未选中的模型。

## 与正式类型求值器组合

[组合测试](combined.mjs) 为同一个没有 `@JsExport` 的 [Reading](sample/Signals.kt) 类同时启用 kjs 正式 FIR 插件和反射 IR 插件。JS 从注册表按名构造实例，Kotlin 以 `ref` 包装后用 `computed` 读取类方法，用 `effect` 统计更新。使用共享 `jsinfer` 和单轮 IR 转换。6 次 Vue 类型请求均由 JVM 或固定结果处理。

| 操作 | 实际执行次数 | 结果 |
| --- | ---: | --- |
| 创建订阅 | 1 | 初始值为 `Shelf/Metro/1` |
| 反射写原始对象 | 1 | 代理读到新值，但不触发更新 |
| 反射写同一对象的 Vue 代理 | 2 | 计算结果变为 `Shelf/Metro/5` |
| 调用 stop 后再写代理 | 2 | 原对象的值已变为 7，监听停止 |

`toRaw(proxy) === original` 在测试中成立。使用反射写入仍然遵循 Vue 对不同访问入口的响应式语义。

## 适用边界

- 标记模式用 [@Reflect](runtime/Reflect.kt) 选择公开类。非公开成员的名称、签名与注解仍可能出现在描述里，访问动作只为允许的公开声明生成。访问策略不提供 JS 级保密或安全隔离，实际产品需明确元数据裁剪规则。
- 类型树可以记录嵌套泛型和星投影。普通无界泛型类按擦除类型分发，不能从一个现成实例还原 `Box<String>` 的实参，也不会逐项检查泛型容器。存在上界的泛型类成员、值类、inner、泛型函数、挂起函数、扩展接收者、可变参数只保留描述或标记为不可调用。
- 对 4 个以内的默认参数支持任意省略组合。更多默认参数只生成省略尾部的路径，避免 `copy` 等方法的分发体随字段数指数膨胀。未知参数、显式 `undefined` 及不匹配的类型会报错。
- 类表只收录本模块的公开、非 external、非注解类。公开嵌套类与接口默认方法有运行测试，未覆盖本地类、顶层函数或完整的继承重载解析。普通 JS 对象不能借用 Kotlin 类的身份。
- 同名注册表和运行时放在模块中适合单库实验。多个独立启用的库进入同一链接单元时，需要把反射运行时提取成共享依赖，并给各模块生成互不冲突的入口。动作编号只在当前产物内部有效。
