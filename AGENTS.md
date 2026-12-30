# kjs 开发约定

遵循 [JVM 与 JavaScript 双栈方向](ROADMAP.md#jvm-与-javascript-双栈)。新增或修改 Kotlin 逻辑时，能用 Common Kotlin 实现的部分优先用 Common Kotlin，即使当前只有 JVM 调用方。

- 将类型推断、投影、符号关系、诊断规则和增量判断写成可移植的 Kotlin。共享接口使用普通数据和 Kotlin 公共 API。
- 在宿主侧读取 FIR、PSI、文件或 TS Checker，提取规则需要的事实。文件访问、并发、通信和宿主对象的生命周期由对应适配层处理。
- 按当前需求逐步拆分。无需为单次改动迁移无关旧代码、建立空模块或补齐第二个运行目标。
