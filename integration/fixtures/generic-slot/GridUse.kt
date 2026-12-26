package records
import `components/Grid.vue`.default as Grid
import com.IceCreamQAQ.KVUE.vdom.RenderFun
import com.IceCreamQAQ.KVUE.kvui.text
import dev.kjs.jsObject
fun show() = RenderFun {
    val rows = arrayListOf(jsObject("id" to 7,"isbn" to "K-001"))
    Grid(rows=rows,rowKey="isbn",onSelect={ text(it.isbn) },slotCell={ cell ->
        RenderFun { text(cell.item.isbn); cell.select(cell.item) }
    })
}
