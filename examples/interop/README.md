# Kotlin 与 TypeScript 的循环引用示例

安装依赖后，在当前目录执行 `npm run demo`。控制台应输出 `《海风来信》 《林间图鉴》 Kotlin`。

- [Book.kt](src/Book.kt) 无需 `@JsExport` 即可导出 `Book` 和公开函数，`@JsIgnore` 把 `decorate` 留给 Kotlin。示例调用 TS 创建和修改实例，并用 `===` 验证引用。
- [catalog.ts](src/catalog.ts) 从 `virtual:kotlin` 导入这个类，将它用作返回类型和构造器。泛型函数 `first` 从 Kotlin 惰性序列中取一个值。
- [verify.ts](src/verify.ts) 验证链接后生成的 TypeScript 声明，包括正向赋值、嵌套字段、结构重载及预期的三处类型错误。
- [run.mjs](run.mjs) 只加载生成的 ESM 模块，校验类身份、可迭代值、无原型对象和被排除的内部函数。

编译后查看 `dist/shelf.d.mts`、`dist/shelf.mjs` 和 `dist/shelf.klib`。示例关闭逐调用 TypeScript 回退，声明提取和最终检查仍使用 TypeScript 6。
