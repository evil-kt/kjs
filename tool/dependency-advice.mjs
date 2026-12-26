import { packageManager } from "../lib/runtime-packages.js"

export function dependencyAdvice(root,error,environment=error.environment ?? "app") {
  const detail=error.message
  const undeclared=/Declare (?:platform package )?((?:@[\w.-]+\/)?[\w-][\w.-]*) in .*package\.json/.exec(detail)
  const missing=/Missing npm (?:dependency|platform) ((?:@[\w.-]+\/)?[\w-][\w.-]*)/.exec(detail)
  const runtime=/cached (?:npm package|file)|runtime (?:file |package )?integrity|archive integrity|Cannot start system JRE/.test(detail)
  if (!undeclared && !missing && !runtime) return
  const name=(undeclared ?? missing)?.[1]
  let command
  if (runtime) command="kjs setup --env "+environment
  else {
    let manager
    try { manager=packageManager(root).id }
    catch(error) {return {environment,message:error.message}}
    if (undeclared) command=manager==="npm" ? "npm install "+name :
      manager==="deno" ? "deno add npm:"+name : manager+" add "+name
    else command=manager+" install"
  }
  const reason=runtime ? detail : undeclared ? detail : detail.replace(/\. Run npm install\.$/,"")
  return {environment,name,command,message:"["+environment+"] "+reason+". Run "+command+" then Sync kjs Project."}
}
