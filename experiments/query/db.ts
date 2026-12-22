// The same field name can have different types in different tables.
export interface Database {
  users: { id: number; name: string; email: string; active: boolean }
  orders: { id: string; total_cents: number }
}

const rows: { [T in keyof Database]: Database[T][] } = {
  users: [
    { id: 42, name: "Ada", email: "ada@example.org", active: true },
    { id: 51, name: "Grace", email: "grace@example.org", active: true },
    { id: 64, name: "Lin", email: "lin@example.org", active: false },
    { id: 78, name: "Hedy", email: "hedy@example.org", active: true },
  ],
  orders: [{ id: "A-17", total_cents: 1299 }],
}

export function query<T extends keyof Database, K extends keyof Database[T]>(
  table: T, columns: K[],
): Pick<Database[T], K>[] {
  return rows[table].map(row => {
    const result = {} as Pick<Database[T], K>
    for (const column of columns) result[column] = row[column]
    return result
  })
}

// A key supplied only at a Kotlin call site becomes a real result member.
export function named<K extends string, V>(key: K, value: V): Record<K, V> {
  return { [key]: value } as Record<K, V>
}

export function pick<T, K extends keyof T>(obj: T, key: K): T[K] {
  return obj[key]
}

export function convert(value: number): string
export function convert(value: string): number
export function convert(value: number | string): string | number {
  return typeof value === "number" ? String(value) : value.length
}

type Response<T> = T extends string ? { text: string; size: number } : { amount: number }

export function inspect<T extends string | number>(value: T): Response<T> {
  return (typeof value === "string" ? { text: value, size: value.length } : { amount: value }) as Response<T>
}

type Signals<K extends string> = Record<`on${Capitalize<K>}` | `off${Capitalize<K>}`, boolean>

export function signals<K extends string>(key: K): Signals<K> {
  const suffix = key.charAt(0).toUpperCase() + key.slice(1)
  return { ["on" + suffix]: true, ["off" + suffix]: false } as Signals<K>
}

// The callback input depends on the selected columns. Its result depends on
// the Kotlin function body and is inferred in a second TS call.
export function select<T extends keyof Database, K extends keyof Database[T], R>(
  table: T, columns: K[], render: (row: Pick<Database[T], K>) => R,
): R[] {
  return query(table, columns).map(row => render(row))
}

export function transform<T, R>(items: T[], render: (row: T) => R): R[] {
  return items.map(row => render(row))
}

export function formatter(prefix: string) {
  return {
    prefix,
    label(value: string): string { return this.prefix + value },
    wrap<K extends string>(key: K, value: string): Record<K, string> {
      return named(key, this.label(value))
    },
  }
}
