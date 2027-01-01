package dev.evilkt.kmr.compiler

actual fun <T> withMonitor(owner: Any, action: () -> T): T = synchronized(owner, action)
