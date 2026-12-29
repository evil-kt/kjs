package books

internal fun <R> invokeNow(task: () -> R): R = task()

internal fun <T, R> mapValue(input: T, mapper: (T) -> R): R {
    return mapper(input)
}

internal fun <T, R> forwardMap(value: T, transform: (T) -> R): R =
    mapValue(mapper = transform, input = value)

@Suppress("RETURN_VALUE_NOT_USED")
internal fun <R> twice(block: () -> R): R {
    block()
    return block.invoke()
}

internal fun <R> postpone(task: () -> R): () -> R = task
internal fun <T> remember(input: T): () -> T = { input }
internal fun <R> wrap(task: () -> R): () -> R = { task() }
