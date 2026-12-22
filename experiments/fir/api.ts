type Profile = {
  id: number
  name: string
  active: boolean
  hidden: string
}

type Public = Readonly<Pick<Profile, "id" | "name" | "active">>
const profile: Profile = { id: 42, name: "Ada", active: true, hidden: "private" }

export function field<K extends keyof Public>(key: K): Public[K] {
  return profile[key]
}
