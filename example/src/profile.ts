export interface Profile {
  id: number
  name: string
  active: boolean
}

export type Summary = Readonly<Pick<Profile, "id" | "name">>
type Unwrap<T> = T extends Promise<infer R> ? R : T

export function summary(): Summary {
  return { id: 42, name: "Ada" }
}

export function read<K extends keyof Summary>(row: Summary, field: K): Summary[K] {
  if (typeof field !== "string") throw new Error("Expected a native JS string key")
  return row[field]
}

export function getId(row: Summary): Unwrap<Promise<Summary["id"]>> {
  return row.id
}

export function identity<T>(value: T): T {
  return value
}
