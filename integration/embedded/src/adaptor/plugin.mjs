export default {
  name:"sample-documents",
  embeddedKotlin:{
    version:1, extensions:[".xml"],
    project({text}) {
      if (!text.startsWith("<card>")) return
      const tags=[["body","fun render() {\n","\n"], ["each","for (",") {\n"], ["label","","\n}\n}"]]
      return {regions:tags.map(([tag,prefix,suffix])=>{
        const start=text.indexOf("<"+tag+">")+tag.length+2
        const end=text.indexOf("</"+tag+">")
        return {start,end,prefix,suffix}
      })}
    }
  }
}
