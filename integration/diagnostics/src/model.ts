export function fetchUser() {
  return {address: {postal: {code: "001", rank: 1}}}
}
export function fetchPeer() {
  return {address: {postal: {code: 123, active: true}}}
}
export function append(xs: string[]) { return xs.push("JS") }
export function head(xs: readonly string[]) { return xs[0] }
export function items(): string[] { return ["one"] }
export function required(row:{address:{postal:{code:string}}}) { return row.address.postal.code }
export function wideText() { return {a:1,b:2,c:3,d:4,e:5,f:6,g:7,zip:"00001"} }
export function wideNumber() { return {a:1,b:2,c:3,d:4,e:5,f:6,g:7,zip:123} }
