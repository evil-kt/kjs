# KVUE 组件桥接

[成员名录](src/Directory.kt) 是真实的 `@VueComponent`。它用 TypeScript 提供数据，用 KVUI 生成 DOM，搜索框的 `vModel` 由 KVUE 编译器插件展开。过滤使用 KVUE 的 `ref` 和 `computed`，点击清空也会更新 Vue 状态。

## 运行

在仓库根目录执行命令。首次使用先运行 `npm ci`。使用 Node.js 22.14+。应用编译优先使用本机 Java 21 或更高版本，缺少兼容的 Java 时使用托管 JRE 21。IDEA 入口使用 IDEA 2026.3 自带的 JBR 25。

```sh
npm run demo:kvue
npm run preview:kvue
```

打开 [本机预览](http://127.0.0.1:5187/)，试着输入 `grace` 或 `#42`，再点清空。只有预览服务运行时链接才有效。可以通过 `PORT` 覆盖端口。

- `npm run idea:kvue` 启动一个独立的 IDEA 沙盒，打开此目录。查看 `src/Directory.kt`，在 `select` 的 Lambda 中键入 `user.`，候选为 `id` 和 `name`。把 `user.name` 改为 `user.email` 会报错。把 `"email"` 加到 `arrayOf` 中后，这个字段就可用了。
- `npm run test:idea:kvue` 在真实 IntelliJ Platform 测试项目中加载组件依赖和 KSP 产物，验证补全和标红。Gradle 依赖已缓存时，两个 IDEA 命令均可追加 `-- --offline`。
- `npm run demo:kvue` 同时执行 KSP、K2、JS 链接和 Vue SSR 断言，最后写入 `dist/`。打开 IDEA 后编辑 Kotlin 调用无需保存即可重新推断。修改组件声明、TS API 或 npm 配置后，重新运行对应命令以更新快照。

## 实际使用的依赖

[dependencies.mjs](dependencies.mjs) 默认复用[书架项目](../../examples/kvue-vite/package.json)的 KVUE npm 依赖。Kotlin、KSP 和 JRE 由 [kjs 工具链](../../src/toolchain.ts) 管理。若希望测试本地构建的 KVUE，可显式设置 `KVUE_HOME` 和 `KVUE_VERSION`，此时会从 KVUE 各模块的 `build/libs` 中加载已有产物。这项覆盖只适用于本实验。

| 作用 | 产物 |
| --- | --- |
| 组件生成 | KVUE KSP、codegen-core、diagnostics-core-jvm，KSP JS 2.3.15 和 KotlinPoet 2.4.0 |
| 前端推断和编译 | Kotlin 2.5.0、kjs FIR 插件及 KVUE 编译器插件和诊断库 |
| Kotlin/JS 链接 | KVUE runtime、KVUI、Kotlin JS stdlib 与 dom-api-compat 2.5.0 的 KLIB |
| 渲染 | npm 的 Vue 和 @vue/server-renderer 3.5.44 |

本机已用 KVUE 0.0.2 的默认编译器 JAR 验证此例，该 JAR 针对 Kotlin 2.4.21 API 构建。其它 KVUE 功能或 Kotlin 版本仍需兼容性测试。IDEA 使用 kjs 插件、真实 KLIB 和 KSP 生成源码。未修改或重新打包 KVUE 自带的 IDEA 插件。

## 数据流

1. [db.ts](../query/db.ts) 的 `select` 返回 `R[]`。TS 给出回调输入 `Pick<Database["users"], "id" | "name">`。K2 在 Lambda 内解析对应的 Kotlin 属性。
2. Lambda 调用 TS 对象方法 `formatter("#").label(...)` 以及 npm Vue 的 `capitalize`。返回的 `String` 交回 TS，结果投影为 `Array<String>`。
3. [ksp.mjs](ksp.mjs) 使用 KVUE 自己的处理器生成 `DirectoryVue`。编译入口同时加载 KVUE IR 插件与 kjs FIR 插件，生成 `directory.mjs`。组件通过 `DirectoryVue.definition.vue` 交给 Vue。
4. SSR 核对成员数、用户文本和输入框，检查未选择的邮箱没有出现在 HTML 中。浏览器用本地模块挂载同一组件，无需访问 CDN。
