import { createHash, randomUUID } from "node:crypto"
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from "node:fs"
import { dirname, resolve } from "node:path"

// 对所有输入使用完整内容摘要。文件名也参与计算，不能用时间戳判断同长度改写。
export function contentKey(files, context = []) {
  const hash = createHash("sha256").update(JSON.stringify(context))
  for (const path of new Set(files.map(file => resolve(file)))) {
    hash.update("\0").update(path).update("\0")
    hash.update(createHash("sha256").update(readFileSync(path)).digest())
  }
  return hash.digest("hex")
}

// 只有成功验证过的整组文件才可复用。发布前再次确认输入，失败时不替换上一版记录。
export function buildRecord(path, inputs, outputs) {
  const key = inputs()
  const signature = () => contentKey(outputs(), [key])
  return {
    matches() {
      try {
        const saved = readFileSync(path, "utf8")
        return saved.length === 64 && saved === signature()
      } catch (error) {
        if (["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code)) return false
        throw error
      }
    },
    publish() {
      const stamp = signature()
      if (key !== inputs()) throw Error("编译期间输入发生变化，不能记录结果")
      mkdirSync(dirname(path), { recursive: true })
      const temp = path + "." + randomUUID()
      try {
        writeFileSync(temp, stamp, { flag: "wx" })
        renameSync(temp, path)
      } finally { rmSync(temp, { force: true }) }
    },
  }
}
