# 从 TypeScript 调用两个 Kotlin/JS 包

在解压后的工程运行 `npm ci` 和 `npm run demo`，预期输出 `Ada/4 KJS/7 editor`。直接在 kjs 源码仓库的本目录使用时，首次运行 `npm install`。

依赖只有两个本地 npm 业务包和 TypeScript 6。TypeScript 通过各包的 `exports.types` 加载生成的 `.d.mts`，Node 通过 `exports.import` 加载同一份编译产物中的 `.mjs`。无需安装 kjs、Kotlin 或 Java。

打开 [main.ts](src/main.ts) 查看调用、嵌套读写和对象引用。运行 `npm run check` 检查 [inference.test.ts](src/inference.test.ts) 中的精确类型和错误用例。删除任意 `@ts-expect-error` 注释即可查看对应的诊断。
