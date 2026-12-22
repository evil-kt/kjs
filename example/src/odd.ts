import { even, type User as KotlinUser } from "./parity.mjs"

export function odd(n: number): boolean {
  return n === 0 ? false : even(n - 1)
}

export function echo(user: KotlinUser): KotlinUser {
  return user
}
