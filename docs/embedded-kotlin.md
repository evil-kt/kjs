# 在其他格式的文档里编辑 Kotlin（验证版）

这个实验需要同时使用本分支的 npm CLI 和 IDEA 插件，版本字段仍是 0.0.8。适配器放在工程依赖的 npm 包中，通过原来的 `kjs.plugins` 注册。IDEA 只负责 Kotlin 注入与分析，宿主语言由它自己的文件类型插件提供。

## 给 npm 绑定插件增加文档投影

[独立 XML 示例](../integration/embedded/src/adaptor/plugin.mjs)将三个片段组合为一个 Kotlin 函数和一个循环。API 见 [EmbeddedKotlinProvider](../tool/index.d.mts)。

```js
export default {
  name: "note-expressions",
  embeddedKotlin: {
    version: 1,
    extensions: [".xml"],
    project({file, text}) {
      const match = /<formula>([^<]+)<\/formula>/.exec(text)
      if (!match) return
      const start = match.index + "<formula>".length
      return {regions: [
        {start, end: start + match[1].length, prefix: "fun value() = ", suffix: "\n"}
      ]}
    }
  }
}
```

- `project` 是同步钩子，运行于受信工程的 Node 语言进程。可返回 `undefined` 将文件交还宿主。每种扩展名只能有一个提供者。此接口不参与 Vite 构建或命令行编译。
- `text` 采用 LF 换行。按原文顺序返回非空、不重叠的 UTF-16 半开区间。每个区间必须完整位于一个可注入的 PSI 宿主中。前后缀只用于构造分析上下文。特殊宿主可对指定区间设置 `replaceSyntax: true`，仅在 Kotlin 实际接管该区域时过滤重叠的宿主语法错误。
- `imports` 可携带逐条的 Kotlin import 指令。CLI 收集这些引用，并在模块的生成源码目录生成只包含导入和上下文函数的文件。IDEA 在正确的 Kotlin/JS 模块内分析代码片段，用户的文档正文不会被写入生成源码。
- 变更通过现有编辑器进程按模块、文件和版本返回。普通输入可以沿用单个区间调整后的偏移量。结构变动等待提供者重新分析。文件归属和 import 图在保存并同步时更新。项目关闭或不再受信后清理本项目中的文档状态。

## 验证

在仓库根目录安装依赖并构建本地 npm 和 IDEA 包，使用 IDEA 2026.3 与 Node 22.14+。

```sh
npm ci --ignore-scripts
npm run pack:npm
npm run build:idea
node --test test/embedded.test.mjs
KJS_TEST_EMBEDDED_PROJECT=integration/embedded node scripts/idea.mjs test --installed
```

测试使用独立的测试启动器和原样解包的 kjs ZIP，在临时 npm 项目中检查循环元素的成员补全、声明位置、未保存修改和恢复。没有对应提供者的普通文件保留原有语言服务。此实验尚未验证任意跨语言重构、大型工程延迟及其他 IDEA 版本。
