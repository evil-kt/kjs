package demo

fun report(name: String, bonus: Int = 2): String {
    val result = Score(name, 40).plus(bonus)
    return label(result.name) + " " + label(identity(result.points))
}

fun main() {
    println(report("KMR"))
}
