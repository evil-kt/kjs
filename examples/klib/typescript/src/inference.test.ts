import { Pair } from "@evil-kt/stdlib"
import { entry, record, preset as userPreset } from "@kjs-example/records"
import { badge, describe, entryRank, field, preset as badgePreset } from "@kjs-example/lookup"

type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2)
  ? (<T>() => T extends Y ? 1 : 2) extends (<T>() => T extends X ? 1 : 2) ? true : false
  : false
type Expect<T extends true> = T

const user = userPreset()
const row = record(["owner", user], ["role", "admin"], ["verified", true])
const owner = field(row, "owner")
const role = field(row, "role")
const precise = badge(record(["id", 42], ["user", owner]))
const rank = field(precise.meta, "rank")
const preset = badgePreset()
const note = field(preset, "note")
const tuple = ["email", "a@b"] as const
const key = record(tuple)
const pair = entry("Ada", 4)

type Checks = [
  Expect<Equal<typeof user, { name: string; meta: { rank: number } }>>,
  Expect<Equal<keyof typeof row, "owner" | "role" | "verified">>,
  Expect<Equal<typeof role, "admin">>,
  Expect<Equal<typeof row.verified, true>>,
  Expect<Equal<typeof owner, typeof user>>,
  Expect<Equal<typeof rank, { id: 42; user: typeof user }>>,
  Expect<Equal<typeof note, string | undefined>>,
  Expect<Equal<typeof preset, Readonly<{ code: string; meta: { rank: number }; note?: string }>>>,
  Expect<Equal<typeof key.email, "a@b">>,
  Expect<Equal<typeof pair, Pair<string, number>>>,
  Expect<Equal<Parameters<typeof entryRank>[0], typeof pair>>
]

owner.meta.rank = 4
preset.meta.rank = 9
describe(owner)

// @ts-expect-error K must be a key of the exact inferred record
field(row, "email")
// @ts-expect-error the preset has no email field
user.email
// @ts-expect-error Kotlin Int is a JS number
user.meta.rank = "4"
// @ts-expect-error Readonly applies to the outer object
preset.code = "other"
// @ts-expect-error the generic result is also readonly
precise.meta = { rank }
// @ts-expect-error note is optional
preset.note.toUpperCase()
// @ts-expect-error tuple keys must be strings
record([42, "value"])
// @ts-expect-error each entry is a pair
record(["name"])
// @ts-expect-error the structural argument requires a numeric rank
describe({ name: "Ada", meta: { rank: "wrong" } })
// @ts-expect-error the two presets have independent structures
describe(preset)
// @ts-expect-error reversed type parameters are not a Pair<string, number>
entryRank(new Pair(42, "wrong"))
// @ts-expect-error a plain object lacks the Kotlin Pair methods
entryRank({ first: "Ada", second: 4 })
