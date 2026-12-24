import { entry, record, preset } from "@kjs-example/records"
import { isEntry, entryRank, field, badge, describe, preset as second } from "@kjs-example/lookup"

const row = record(["user", preset()], ["card", badge(second())])
const x = entry(describe(field(row, "user")), row.card.meta.rank.meta.rank)
console.log(x.first, entryRank(x), isEntry(x))
