interface Row {readonly title:string}
export function read():AsyncIterable<Row> {
 return (async function*() {
   try {yield {title:"Ada"}; yield {title:"Bob"}}
   finally {(globalThis as any).steps.push("closed")}
 })()
}
