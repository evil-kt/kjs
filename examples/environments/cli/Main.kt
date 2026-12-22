package sample.cli

import dev.kjs.globals.process
import sample.message
import sample.prefix

fun main() {
    println(prefix() + " " + message(process.version))
}
