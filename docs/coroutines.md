# Kotlin 协程与 JavaScript 异步互操作

在仓库根目录运行 `npm run demo:coroutines`，或用 `npm run idea:coroutines` 打开[异步书架](../examples/async-books)。示例使用 TypeScript 6，关闭逐调用回退，只装 kjs 即可运行。`npm run pack:async-books` 可生成带 CLI 和锁文件的独立工程。

## Kotlin 查询，JS 等待

[目录服务](../examples/async-books/src/catalog.ts)返回 `Promise<Book>`。Kotlin 可以先发起多个请求，在需要结果的地方显式等待。

```kotlin
import local.catalog.*

@JsExport
suspend fun titles(): String {
    val a = fetchBook(1.0)
    val b = fetchBook(2.0)
    return a.await().title + " & " + b.await().title
}
```

```ts
import { findBook, titles, saveAll } from "./dist/books.mjs"

const title = (await findBook(1))?.title
const summary = await titles()
const results = await Promise.all(saveAll())
```

`fetchBook(1.0).title`、`fetchBook(1.0).await().email`、写入 `book.id` 以及在普通函数里直接 `await()` 均会报错。`Promise<Book?>` 在等待后判空，`Promise<Book>?` 需要先检查句柄。`then` 返回另一个 Promise 时，后续回调和 `await()` 直接拿到最终值。`then`、`catch`、`finally` 支持挂起函数引用。`catch { null }` 会保留成功路径并将结果设为可空。

| Kotlin 声明 | JS 和 TS 调用方 |
| --- | --- |
| `suspend fun load(): Book` | `load(): Promise<Book>` |
| `fun start(): Promise<Book>` | `start(): Promise<Book>`。Kotlin 可在同步代码中调用 `start` |
| `suspend fun save(): Unit` | `save(): Promise<void>`，成功时 `await save() === undefined` |
| `suspend fun <T> echo(x:T):T` | `echo<T>(x:T): Promise<Awaited<T>>` |
| `fun job(): suspend (Int) -> String` | `job(): (id:number) => Promise<string>` |

`suspend` 是 Kotlin 函数的调用约定。KLIB 中的原始返回类型仍然是恢复后的 Kotlin 值。[导出索引](../compiler/fir/KlibIndex.kt)单独记录挂起标记和所属类，[声明生成器](../tool/declarations.mjs)在链接器生成的 Promise 内补充 `jsinfer`、原生 Map、Set 和只读约束。`@JsSignature` 描述 Kotlin 函数返回的值，挂起导出会在 JS 边界应用 `Promise<Awaited<…>>`。已有项目显式设置的编译器选项优先，默认对 Kotlin 2.4 和 2.5 开启 `-Xsuspend-lambda-exporting`。

按文件输出会为跨文件的 `Book` 和链接器的 `KtMap` 等类型补上 `import type`，使独立 TS 消费端也能开启完整声明检查。可空结果和显式 Promise 内部的集合保留已证明的原生存储。若某个实际分支可以返回任意 Kotlin Map，公开声明会保留 Kotlin 的集合约束。

[声明预处理](../tool/type-ir.mjs)按 TS 标准库中的符号身份识别 `Promise`、`PromiseLike`、`Awaited` 和 `AsyncIterable`。项目自己声明的同名接口仍然保留自有字段。JVM 处理常见泛型、可空值、数组、回调和别名。只有 `then` 成员的自定义结构可能需要 TS 检查器，`typescript.fallback: "error"` 会指出具体边界。

Kotlin 2.4.21 与 2.5.0 都验证了导入的 `type Request<T> = Promise<T>`、Promise 常量及其嵌套成员。直接导入 `npm.vue.nextTick` 时，TS 的 `this` 伪参数不占用 Kotlin 参数位置。另用[真实 Vue 回调](../integration/async/Vue.kt)验证 `watch`、`onMounted`、等待和错误上报。

[基础等待](../tool/Promise.kt)使用 JS Promise 解析规则接收结果，外部 thenable 即使多次回调也只恢复一次。JS Error 保留原异常，字符串、`null`、`undefined` 等拒绝原因保存在 `kotlin.js.PromiseRejection.reason`。这一层只使用 Kotlin 标准库与 kjs 自带的运行时 KLIB，等待不会创建 Job。

## JS 传入挂起回调

[书架示例](../examples/async-books/src/Main.kt)导出了下面这个函数。JS 回调的参数个数等于业务参数个数，Kotlin 会等待回调完成。

```kotlin
@JsExport
suspend fun visitBook(id: Double, visit: suspend (Book) -> Unit) {
    visit(fetchBook(id).await())
}
```

```js
const result = await visitBook(1, async (...args) => {
  console.assert(args.length === 1)
  await save(args[0])
})
console.assert(result === undefined)
```

从 `0.33.0-coroutines.2` 起，kjs 在链接阶段处理两个方向。[应用链接](../compiler/backend/JsEntry.kt)和[标准库制包](../packages/stdlib/StdlibLink.kt)共用[挂起回调与完成值的转换规则](../compiler/backend/CoroutineInterop.kt)。在 Kotlin 生成挂起导出桥接后、添加 Continuation 前处理回调，生成 JS 之前按已解析的函数符号[传递完成标记并标识挂起函数值](../compiler/backend/RuntimeCalls.kt)。这一过程不改写编译器字节码。旧的 KLIB 可通过新版 kjs 重新链接，已生成的 JS 则需要重新构建。

- **Kotlin 到 JS**。从 `0.33.0-coroutines.3` 起，非空 `Unit` 的挂起函数、类方法和挂起函数值在协程成功完成时直接调用 `resolve(undefined)`。导出入口返回原始 Promise。转换不再注册 `.then`，也不会额外创建一个 Promise。可空的 `Unit?`、普通函数显式返回的 `Promise<Unit>`、`Any` 及泛型透传的值保留原样，Kotlin 内部仍能取得 `Unit` 单例。
- **JS 到 Kotlin**。kjs 给 Kotlin 生成的挂起函数值添加不可枚举的 `Symbol.for("dev.kjs.suspend.v1")` 标记，原生 Kotlin 调用继续传递当前协程上下文。JS 回调只接收声明的参数，包括显式的扩展接收者。实际调用前只求值一次回调和各个参数。`startCoroutine` 和 `createCoroutine` 也支持这条路径，后者等到 `resume` 才执行回调。
- **完成与异常**。JS 函数可以同步抛错或返回拒绝的 Promise。普通 Error 保留对象身份。Kotlin 协程运行时用空值表示无异常，因此回调抛出或拒绝 `null`、`undefined` 时，kjs 会将原值保存在错误的 `reason` 上。`suspend () -> Unit` 在 Kotlin 内部忽略 JS 的完成值并恢复为 `Unit`。

Kotlin 2.4.21 和 2.5.0 都验证了零参、单参、双参、函数引用和延迟启动。[导出用例](../integration/coroutine-exports.test.mjs)还覆盖共享运行时的两种输出布局与独立 npm 消费端。[Vite 用例](../integration/coroutine-vite.test.mjs)运行热更新前后的真实模块。使用默认 ES2015 目标即可导出挂起 Lambda，传统 ES5 状态机仍受 Kotlin 编译器的导出限制。

### Unit 的完成时序

后端根据 Kotlin 的返回类型选择是否丢弃结果，在 `promisify` 创建的完成对象里记录这个选择。`orPromise` 只在 JS 路径上转交标记。Kotlin 调用同一个挂起 Lambda 时仍使用原有的生成器和协程上下文。失败继续使用原来的 `reject`。

[时序检查](../integration/coroutine-fixture.mjs)在独立的 Node 进程里观察 Promise 的构造、原始解析参数和 JS 入口返回的对象。对只挂起一次、由 `queueMicrotask` 恢复的函数，旧版调用方在第二个嵌套微任务之后恢复，新版在两个微任务之间恢复。函数体主动发起的请求或等待仍有各自的调度。[异步书架](../examples/async-books/run.mjs)用可控的 JS 回调复现了这个顺序。

[共享标准库](shared-stdlib.md)支持直接完成 Unit。更新 kjs 后重新链接即可。旧式独立包需要具备 `kjsStdlib.unitCompletion: 1`。

## 事件回调

对于 `onBook(handler: (book: Book) => void)`，以下四种写法可以共用一个 TS 声明。`save` 是挂起函数，`log` 是普通函数。

```kotlin
val saved: suspend (Book) -> String = ::save
onBook(::save)
onBook(saved)
onBook { save(it) }
onBook { log(it) }
offBook(saved)
```

FIR 先按 TS 参数类型分析 Lambda。遇到已经解析到的挂起调用才改变该 Lambda 的调用约定。普通 Kotlin API 保持 K2 的原有规则。保存的处理器按同一对象注册和移除。重新求值 `::save` 不保证返回同一个 JS 引用。

| TS 对回调的要求 | kjs 的处理 |
| --- | --- |
| `void` | 同步结果、同步抛错和挂起回调的 Promise 原样交给宿主 |
| `Promise<R>` | 检查普通函数返回的 Promise 或挂起函数的完成值 |
| `R \| Promise<R>` | 检查两种分支。`void \| Promise<void>` 会拒绝 `Promise<string>` |
| `boolean`、`number`、`undefined` | 需要同步返回，异步回调在实参处报错 |
| 自由泛型 `R` | 按 JS 实际得到的返回值推断。`mapBooks { save(it) }` 得到 `Array<Promise<String>>` |
| `any`、`unknown` | 保留调用方式，对宿主是否等待和处理拒绝不作推断 |

**返回类型为 `void` 无法证明宿主会处理拒绝。** kjs 对这类异步回调报告 `KJS_IGNORED_PROMISE`。可以在回调内捕获异常，或在确认宿主会接管拒绝后局部抑制提示。示例的 `notify` 用 `Promise.all` 等待所有处理器。kjs 不会自动添加 `launch`、`catch` 或全局作用域。

## 可选的结构化并发

在需要 `Job`、`CoroutineScope` 或 `Flow` 的 `kotlin.json` 环境里启用 `coroutines`。只需安装 kjs，`dependencies` 数组可以留空。

```json
{
  "platform": "browser",
  "coroutines": true
}
```

kjs 0.0.3 选择 `@evil-kt/coroutines@0.0.3-1.10.2`，支持 Kotlin 2.5.0 的原生集合 ABI 和 ES2015 及以上目标。制包时按[锁文件](../packages/coroutines/artifacts.lock.json)获取 kotlinx.coroutines 1.10.2、atomicfu 0.26.1 和 Kotlin DOM 兼容库 2.5.0，并编译[适配层](../packages/coroutines/src)。应用运行 `kjs setup`、编译或导入 IDEA 时，kjs 通过[包管理器](npm-release.md#项目如何取包)下载这个 npm 包，校验并合入四个 KLIB。DOM KLIB 不改变项目选择的 TS 全局环境。缓存齐备后可用 `kjs compile --offline`。

同一编译图按 KLIB 模块名和摘要去重，内容冲突会报错。通过 `dependsOn` 引用启用协程的环境会自动继承依赖，显式关闭会给出冲突提示。独立环境默认关闭。消费另一个 npm 包中的协程 KLIB 时，也要在最终应用启用 `coroutines`。`kjs env` 可以核对各环境的选择。

```kotlin
import dev.kjs.coroutines.*
import kotlinx.coroutines.*
import kotlin.js.Promise

fun load(
    owner: JsTaskScope,
    signal: AbortSignal,
    request: (AbortSignal) -> Promise<String>
): Promise<String> = owner.promise(signal) {
    awaitAbortable { ownedSignal -> request(ownedSignal) }
}
```

- 普通 `Promise.await()` 只等待结果。导入 `kotlinx.coroutines.await` 后优先选用其可取消版本，取消等待仍允许其他 JS 消费者使用原 Promise。
- `owner.promise(signal)` 为本次调用创建子任务。信号已中止时跳过任务体，运行时中止会取消该任务。成功、异常和取消都会清理信号监听器。`SignalCancellation.reason` 保存传入的原因。
- `awaitAbortable` 为新请求创建独立的控制器。任务取消时调用控制器的 `abort()`。底层操作需要实际支持并使用该信号。
- `JsTaskScope(parent)` 持有自己的 `SupervisorJob`。`dispose()` 只取消其子任务，可重复调用。`bind` 接收宿主提供的释放注册函数，`onDispose` 可移除事件监听器。对于直接丢弃结果的事件，`listener(onError) { ... }` 明确选择由作用域启动任务和接收错误。
- 插件可通过 [KotlinBinding 回调约定](binding-plugins.md#回调作用域)取得调用处的作用域和回调的真实挂起标记。对应[测试适配器](../integration/async/host/adapter.mjs)在作用域内调用 Kotlin 挂起处理器，保留取消传播。直接从 JS 启动的 Promise 自身不提供这样的传播。

## Flow 和 AsyncIterable

```kotlin
import dev.kjs.coroutines.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.*

fun rows(scope: CoroutineScope) = flowOf("Kotlin", "JavaScript").asAsyncIterable(scope)
suspend fun first(rows: kotlin.js.JsAsyncIterable<String>) = rows.asFlow().first()
```

每次调用 `[Symbol.asyncIterator]()` 都得到独立迭代器。第一次 `next()` 才收集 Flow，`emit` 会等到下一次请求才继续。并发请求按顺序结算，适配器只保存尚未完成的请求。Flow 自己使用的 `buffer` 等操作符仍有各自的预取语义。`for await…of` 提前退出、`return()` 与 `throw()` 都会等待 Kotlin 清理完成。

反向适配一次读取一个结果，`take(1)`、下游异常或取消会在 `finally` 中调用上游可选的 `return()`。正常读到 `done` 后不重复关闭。上游若一直不响应关闭请求，清理也可能等待。当前支持单元素类型参数的 `AsyncIterable<T>`，不承诺完整的异步生成器双向传值协议。

## 验收与边界

| 命令 | 验证内容 |
| --- | --- |
| `npm run test:coroutines` | 独立 npm KLIB 消费端和纯 TS 6 消费端、Node 行为、回调正反例、Vite、取消和流 |
| `npm run bench:coroutines` | 修改挂起函数的函数体，测量编译耗时和 Vite WebSocket 通知耗时 |
| `npm run test:idea:coroutines` | Kotlin 的 `await`、嵌套字段、事件参数补全、诊断位置及撤销 |
| `npm run test:idea:live`、`npm run test:idea:live:module` | 未保存地增删 `suspend`、切换返回字段和回调参数、泛型 `@JsSignature` 与双入口 TS 检查 |
| `npm run test:vue` | 比对 136 个调用及 73 个诊断反例。`nextTick` 直接求值为 `Promise<void>`，`serverPrefetch` 保留 Promise 结果 |

[本机 HMR 实测](../scripts/bench-coroutines.mjs)使用按文件输出、共享标准库和直接导入 `Main.kt`。先预热三次，再改动挂起函数体 12 次，只有 `Main.kt` 重新编译。下表单位为毫秒，未计入浏览器渲染。WebSocket 通知从写入 Kotlin 文件开始计时，包含编译和文件监听。

| 计时范围 | 最小值 | 中位数 | 最大值 |
| --- | ---: | ---: | ---: |
| 常驻 FIR 至 KLIB | 14 | 17 | 25 |
| 常驻 IR 链接 | 2 | 3 | 6 |
| 开发构建 | 27 | 31 | 40 |
| 写文件至 Vite WebSocket 通知 | 78.4 | 96.4 | 109.3 |

去掉 `suspend` 时重新分析 `Main.kt` 与 `Header.kt`，不兼容的 TS 消费端阻止发布，单独修复 TS 即可恢复。IDEA 从未保存的修饰符修改到 TS 诊断，多轮按文件约 334～408 ms，整模块约 324～358 ms，均只分析一个 Kotlin 文件。这些数字是本机样本。

[Vite 最小库对照](../integration/coroutine-runtime.test.mjs)使用按文件输出与共享 `@evil-kt/stdlib`。本轮仅导出一个挂起函数时，未安装扩展包与安装后未调用的 gzip 体积分别为 10,631 和 10,632 字节。调用 `kotlinx.coroutines.delay(1)` 后为 59,404 字节。两个 npm 模块在同一链接图内共享 `Dispatchers.Default`。分别独立链接的 JS 产物仍可能各自初始化 kotlinx.coroutines。
