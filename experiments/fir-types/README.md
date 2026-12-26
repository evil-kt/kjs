# FIR 结构类型回归

[测试程序](run.mjs)通过正式插件在原版 K2 上检查结构赋值、泛型、成员读写和可空性。TS 6 预先解析 [Fixture.kt](Fixture.kt) 的签名和 `@JsView` 类型。消费端的独立 JVM 只加载上游 KLIB 的投影索引，运行期间没有 TS 查询服务。

## 运行

```sh
npm run test:fir-types
KOTLIN=2.4.21 node experiments/fir-types/run.mjs --matrix
npm run test:idea:fir-klib
```

直接运行 `node experiments/fir-types/run.mjs` 可跳过重载与公开声明两项检查。每轮结果保存在 `.kjs/fir-types/<版本>/run-*/` 的 `results.json` 和各用例的 `diagnostics.txt` 中。

## 验收内容

- [Good.kt](Good.kt) 验证 `identity`、`choose`、条件表达式、列表、嵌套读写与显式参数类型。两个分支分别返回 `Ada/Ada/Ada/Ada/4` 和 `Bob/Bob/Ada/Ada/4`。
- [Nullable.kt](Nullable.kt) 覆盖安全调用和判空后的智能转换。[Bad.kt](Bad.kt) 和 [Limits.kt](Limits.kt) 检查错误赋值、缺失字段、只读属性、泛型上界和列表实参。
- [Downstream.kt](Downstream.kt) 仅凭 KLIB 恢复嵌套字段与显式返回类型，执行结果为 `Ada/4`。程序解压 KLIB，检查临时视图没有进入公开产物。
- [Overloads.kt](Overloads.kt) 复现擦除后签名冲突。两个仅靠对象结构区分的 `jsinfer` 形参即使指定不同 `@JsName` 也不能获得独立的 Kotlin IR 签名。[Export.kt](Export.kt) 检查最终声明保留嵌套字段。

[TsType](../../compiler/fir/TypeModel.kt) 保存结构，[FIR 视图](../../compiler/fir/EditorViews.kt) 在当前会话提供作用域与有限的公共父类型。IR 转换清理临时符号，KLIB 用 `@JsView` 和投影索引传递结构。适用范围见[原版编译器说明](../../docs/stock-compiler.md)与[IDEA 双包示例](idea/README.md)。

此前修改 K2 类和加入 Cone 分支的实验保留在[历史版本](https://github.com/evil-kt/kjs/tree/c74de36/experiments/fir-types)。当前矩阵直接检查编译结果与诊断，运行无需历史覆盖类。
