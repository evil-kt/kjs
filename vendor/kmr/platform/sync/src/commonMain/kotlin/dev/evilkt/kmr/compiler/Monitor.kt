package dev.evilkt.kmr.compiler

/**
 * Execute [action] once, synchronously, with mutual exclusion by [owner] identity.
 * Support reentry by the current thread and release the monitor on exceptions.
 * A host guaranteeing serial access to each owner may call [action] directly.
 */
expect fun <T> withMonitor(owner: Any, action: () -> T): T
