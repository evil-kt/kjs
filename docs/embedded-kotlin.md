# 在其他格式的文档里编辑 Kotlin

需要支持 `embedded-kotlin` 的 npm CLI 和 IDEA 插件。本地开发包的版本字段仍是 0.0.8。适配器放在工程依赖的 npm 包中，通过原来的 `kjs.plugins` 注册。IDEA 只负责 Kotlin 注入与分析，宿主语言由它自己的文件类型插件提供。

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
- 如果宿主把使用位置放在声明前，仍按原文件顺序提供 `regions`。用 `analysisStart` 指定第一个参与 Kotlin 分析的区间下标，默认是 0。分析到文件末尾后从第一个区间继续。文档级 `prefix` 和 `suffix` 包在整个序列外。编辑器保留原文顺序，补全、跳转和诊断使用双向偏移映射。
- `imports` 携带逐条的 Kotlin import 指令。CLI 在模块的生成源码目录生成只包含上下文函数的文件。IDEA 将实时导入传给 K2，用户的文档正文和草稿导入不会被写入该文件。
- 变更通过现有编辑器进程按模块、文件和版本返回。普通输入可以沿用单个区间调整后的偏移量。结构变动等待提供者重新分析。普通 Kotlin 导入、别名变更和删除直接反映在当前片段中。使用新的 npm、local、node 或文件模块符号会通过已有的未保存导入通道更新依赖，无需手动保存或重启。首次关联文件或更改脚本语言仍需保存并同步。项目关闭或不再受信后清理本项目中的文档状态。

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
