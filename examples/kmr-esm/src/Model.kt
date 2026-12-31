package demo

data class Score(val name: String, val points: Int) {
    fun plus(bonus: Int) = copy(points = points + bonus)
}

fun <T> identity(value: T) = value
fun label(value: Int) = "score=$value"
fun label(value: String) = "user=$value"
