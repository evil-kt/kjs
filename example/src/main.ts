import { User, describe, displayProfile, even, roundTrip } from "./parity.mjs"
import { odd } from "./odd.js"

const user = new User("Ada")
console.log("even(10) =", even(10))
console.log("odd(11) =", odd(11))
console.log("describe(7) =", describe(7))
console.log("same User =", roundTrip(user) === user)
console.log("profile =", displayProfile())
