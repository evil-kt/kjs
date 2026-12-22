import { record, preset as userPreset } from "@kjs-example/records"
import { badge, describe, field, preset as badgePreset } from "@kjs-example/lookup"

const user = userPreset()
const account = record(["user", user], ["role", "editor"], ["active", true])
const meta = field(field(account, "user"), "meta")
meta.rank += 1

const card = badge(badgePreset())
const rank = field(field(card.meta, "rank").meta, "rank")
const summary = `${describe(account.user)}/${user.meta.rank} ${card.code}/${rank} ${account.role}`

if (summary !== "Ada/4 KJS/7 editor" || meta !== user.meta || !account.active ||
    Object.getPrototypeOf(account) !== null || card.note !== undefined) {
  throw new Error("Kotlin exports returned an unexpected value")
}
console.log(summary)
