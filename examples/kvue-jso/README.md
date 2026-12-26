# KVUE 的 jso 和 TypeScript 类型签名

打开 `src/Profile.kt`，在 `val code: String = user.address.postal.code` 这一行删除最后一个 `code`，在点号后调用 IDEA 基本补全。

| 输入 | 预期结果 |
| --- | --- |
| `user.` | `active: Boolean`、`address: { city, postal }`、`count: Int`、`name: String` |
| `user.address.` | `city: String`、`postal: { code, verified }` |
| `user.address.postal.` | `code: String`、`verified: Boolean` |
| `user.address.postal.email` | 字段不存在 |
| `user.address.city = 42` | 不能把 Int 写入 String |
| `user.address.postal.verified = "yes"` | 不能把 String 写入 Boolean |

## 运行

在 kjs 仓库根目录执行 `npm ci` 后，`npm run idea:jso` 会打开独立的 IDEA 2026.3 沙箱，`npm run demo:jso` 会编译并用 Node 检查返回对象和写入结果。`npm run test:idea:jso` 在禁用 Gradle 的真实无界面 IDEA 中验证上表和未保存编辑。

使用独立压缩包时，在解压的 `kvue-jso` 目录执行以下命令。

```sh
npm ci
npm run build
node run.mjs
```

安装 npm 依赖后运行 `npx kjs idea`，使用独立的 IDEA 2026.3 实例。首次使用需要下载未缓存的工具链。无需先启动 Vite。

## 实现方式与范围

本示例使用未标注的 KVUE 0.0.2。库作者若能重新构建 KVUE，可使用[独立注解包](../../packages/annotations/README.md)在原来的 `dynamic` 函数上标注 `@JsSignature`。消费端可以移除 `src/Jso.kt`，在 `Profile.kt` 中直接导入 KVUE 的 `jso`。

`src/Jso.kt` 用一个很薄的 Kotlin 函数转发到 `@icecreamqaq/kvue` 的运行库。KVUE 的 KLIB 和源码保持原样。`kotlin.json` 仅启用 kjs 的 FIR 扩展，不需要 KSP、KVUE 编译器插件或外部 TS 入口。

`dev.kjs.jsinfer` 是共享标记 KLIB 中的编译期接口。本原型在启用标准库、ECMAScript 类型与 kjs 投影的环境里提供它。使用 `@JsSignature` 标注顶层函数的 TS 调用签名，再把返回类型声明为 `jsinfer`。调用处让 Kotlin 自动推断局部变量类型。显式声明为 `dynamic` 或 `Any` 会丢失字段信息。

K2 在调用点把 `to` 和 `Pair` 的静态信息转换为 TS 元组。JVM 求解映射类型，`jsinfer` 上的 `TsView` 提供可读写的字段。IR 直接生成 JS 访问。JS 端仍然执行 KVUE 原有的构造函数。

本例面向静态字符串键和有限的嵌套结构。可选字段以可空类型读取。运行时才确定的键、非标识符键和过于复杂的结构可能无法投影。建议使用唯一的键，重复键会按 TS 映射的联合类型计算。签名是库作者对实现的声明，运行时不会自动校验返回值。
