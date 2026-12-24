import { Pair } from "@evil-kt/stdlib"
import { entry, record, preset as userPreset } from "@kjs-example/records"
import { badge, describe, entryRank, field, isEntry, preset as badgePreset } from "@kjs-example/lookup"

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

// Records constructs a Kotlin Pair. Lookup uses Kotlin's is operator,
// and this client uses JS instanceof against the npm runtime.
const pair: Pair<string, number> = entry(user.name, user.meta.rank)
if (!(pair instanceof Pair) || !isEntry(pair) || entryRank(pair) !== 4 ||
    !isEntry(new Pair("TypeScript", 5)) || isEntry({first:"Ada", second:4})) {
  throw new Error("Kotlin/JS runtime identity mismatch")
}
console.log("Shared Kotlin Pair", pair.first, pair.second)
