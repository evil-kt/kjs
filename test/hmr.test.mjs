import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { createRenderer, getCurrentInstance, h, nextTick, onUnmounted, ref } from "vue"
import { componentBridge, componentRevision } from "../tool/hmr.mjs"
import { connect } from "../tool/hmr-client.mjs"

test("class ranges distinguish two components in the same file and detect shared changes", t => {
  const root = mkdtempSync(join(tmpdir(), "kvue-hmr-"))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const file = join(root, "Both.kt")
  const generated = ["First", "Second"].map(name => {
    const path = join(root, name + "KVueGenerated.kt")
    writeFileSync(path, `package ui\npublic object ${name}Vue {\n  public val definition: ComponentDefinition<${name}> = ComponentDefinition()\n}`)
    return path
  })
  const { entries } = componentBridge(generated, root, {
    definitionType: "ComponentDefinition", definitionProperty: "definition", value: "vue",
  })
  const revision = (text, shared = "common") => {
    const items = [`class First { val value = "${text}" }`, "class Second {}"]
    let src = "package ui\nval x = " + JSON.stringify(shared) + "\n"
    const lines = items.map((body, i) => {
      const start = src.length
      src += body + "\n"
      return [entries[i].name, start, start + body.length, file].join("\t")
    })
    writeFileSync(file, src.replaceAll("\n", "\r\n"))
    return componentRevision({ root, module: "app" }, entries, [file], lines.join("\n"), "stable")
  }
  const a = revision("a")
  const b = revision("longer 📖")
  assert.equal(a.shared, b.shared)
  assert.notEqual(a.components["ui.First"].hash, b.components["ui.First"].hash)
  assert.deepEqual(a.components["ui.Second"], b.components["ui.Second"])
  assert.notEqual(a.shared, revision("a", "changed").shared)
  assert.equal(componentRevision({ root }, entries, [file], "", ""), null)
})

// Exercise Vue's real component records, scheduling and unmount path using a
// minimal host. Checking setup IDs catches remounts even with persisted state.
const renderer = createRenderer({
  createElement: type => ({ type, children: [] }),
  createText: text => ({ text }),
  createComment: text => ({ text }),
  setText: (n, text) => { n.text = text },
  setElementText: (n, text) => { n.text = text },
  parentNode: n => n.parent,
  nextSibling(n) {
    const siblings = n.parent.children
    return siblings[siblings.indexOf(n) + 1] ?? null
  },
  patchProp: (n, key, _old, value) => { n[key] = value },
  insert(n, parent, before) {
    n.parent = parent
    parent.children.splice(before ? parent.children.indexOf(before) : parent.children.length, 0, n)
  },
  remove(n) { n.parent.children.splice(n.parent.children.indexOf(n), 1) },
})

test("Vue reload replaces the edited component, preserves siblings and updates future mounts", async t => {
  const instances = {}
  const disposed = []
  const reloaded = []
  const fallback = []
  const visible = ref(true)
  let draft
  function snapshot(heading, editor, shared = "v1") {
    const options = {}
    const components = {}
    function define(name, hash, render) {
      components[name] = { hash, file: name + ".kt" }
      options[name] = {
        name, setup(_, ctx) {
          assert.equal(typeof ctx.emit, "function")
          instances[name] = getCurrentInstance().uid
          onUnmounted(() => disposed.push(name))
          return render()
        },
      }
    }
    define("Heading", heading, () => () => h("h1", heading))
    define("Editor", editor, () => {
      draft = ref("initial")
      return () => h("p", editor + " " + draft.value)
    })
    define("Parent", "same", () => () => h("section", [
      h(options.Heading), visible.value ? h(options.Editor) : null,
    ]))
    return { __kjsRevision: { scope: "hmr-test", components, shared }, __kjsComponents: () => options }
  }
  const initial = snapshot("a", "one")
  const update = connect(initial, globalThis.__VUE_HMR_RUNTIME__, reason => fallback.push(reason),
    name => reloaded.push(name))
  const container = { children: [] }
  const app = renderer.createApp(initial.__kjsComponents().Parent)
  app.mount(container)
  t.after(() => app.unmount())
  const first = { ...instances }
  draft.value = "unsaved"
  await nextTick()
  update(snapshot("b", "one"))
  await nextTick()
  const [header, form] = container.children[0].children
  assert.equal(header.text, "b")
  assert.equal(form.text, "one unsaved")
  assert.equal(instances.Parent, first.Parent)
  assert.equal(instances.Editor, first.Editor)
  assert.notEqual(instances.Heading, first.Heading)
  assert.deepEqual(disposed, ["Heading"])
  assert.deepEqual(reloaded, ["Heading"])
  const second = instances.Heading
  update(snapshot("c", "one"))
  await nextTick()
  assert.notEqual(instances.Heading, second)
  assert.equal(instances.Editor, first.Editor)
  assert.equal(draft.value, "unsaved")
  visible.value = false
  await nextTick()
  update(snapshot("c", "two"))
  await nextTick()
  visible.value = true
  await nextTick()
  assert.equal(container.children[0].children[1].text, "two initial")
  assert.deepEqual(reloaded, ["Heading", "Heading", "Editor"])
  assert.deepEqual(fallback, [])
  update(snapshot("c", "two", "v2"))
  assert.equal(fallback.length, 1)
})

test("missing Vue dev runtime uses safe fallback, failed loads do nothing", () => {
  const reasons = []
  const update = connect({}, null, why => reasons.push(why))
  update(undefined)
  assert.equal(reasons.length, 0)
  update({})
  assert.equal(reasons.length, 1)
})

test("all instances of a changed type reload, including those mounted after an update", async t => {
  const ids = []
  const rows = ref(["a", "b"])
  const fallback = []
  const reloads = []
  function linked(hash) {
    const cover = {
      props: ["title"],
      setup(props) {
        ids.push(getCurrentInstance().uid)
        return () => h("span", hash + props.title)
      },
    }
    return {
      __kjsComponents: () => ({ "books.Cover": cover }),
      __kjsRevision: { scope: "covers", shared: "same", components: {
        "books.Cover": { file: "Cover.kt", hash },
      } },
    }
  }
  const initial = linked("first-")
  const update = connect(initial, globalThis.__VUE_HMR_RUNTIME__,
    reason => fallback.push(reason), name => reloads.push(name))
  const cover = initial.__kjsComponents()["books.Cover"]
  const app = renderer.createApp({
    render: () => h("div", rows.value.map(title => h(cover, { key: title, title }))),
  })
  const root = { children: [] }
  const text = () => root.children[0].children.map(n => n.text)
  app.mount(root)
  t.after(() => app.unmount())
  assert.deepEqual(text(), ["first-a", "first-b"])
  update(undefined)
  update(linked("first-"))
  await nextTick()
  assert.equal(ids.length, 2)
  update(linked("second-"))
  await nextTick()
  assert.deepEqual(text(), ["second-a", "second-b"])
  rows.value.push("c")
  await nextTick()
  assert.deepEqual(text(), ["second-a", "second-b", "second-c"])
  update(linked("third-"))
  await nextTick()
  assert.deepEqual(text(), ["third-a", "third-b", "third-c"])
  assert.equal(new Set(ids).size, 8)
  assert.deepEqual(reloads, ["books.Cover", "books.Cover"])
  assert.deepEqual(fallback, [])
  const incompatible = linked("fourth-")
  incompatible.__kjsRevision.components = { "other.Cover": { file: "Cover.kt", hash: "fourth-" } }
  update(incompatible)
  assert.equal(fallback.length, 1)
  assert.equal(reloads.length, 2)
})

test("HMR indexes generic component definitions by class, not a specialization", t => {
  const root=mkdtempSync(join(tmpdir(),"kjs-generic-hmr-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const generated=["out Grid<*>","out Picker<*, *>","Renderer<Book>"].map((type,i)=>{
    const file=join(root,"Component"+i+".kt")
    writeFileSync(file,`package app
public object Factory${i} {
  public val definition: ComponentDefinition<${type}> = make()
}`)
    return file
  })
  const {entries}=componentBridge(generated,root,{
    definitionType:"ComponentDefinition",definitionProperty:"definition",value:"vue"
  })
  assert.deepEqual(entries.map(e=>[e.name,e.reference]),[
    ["app.Grid","app.Factory0.definition.vue"],["app.Picker","app.Factory1.definition.vue"]
  ])
})
