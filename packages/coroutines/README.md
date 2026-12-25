# @evil-kt/coroutines

Optional structured concurrency for kjs on Kotlin 2.5.0. This package supplies JS KLIBs for kotlinx.coroutines 1.10.2, atomicfu 0.26.1, Kotlin DOM API compatibility and kjs adapters. The Kotlin/JS linker owns the JavaScript output. No install scripts, compiler plugins or global scopes are required.

Build with `npm run pack:coroutines` in the kjs repository. Install the resulting local tarball in the consuming project and enable the Kotlin platform. If `kotlin.json` explicitly lists dependencies, include `@evil-kt/coroutines`. Import `kotlinx.coroutines.await` for cancellable waiting on a shared promise.

```kotlin
import dev.kjs.coroutines.*
import kotlinx.coroutines.*
import kotlin.js.Promise

fun load(scope: JsTaskScope, signal: AbortSignal, request: (AbortSignal) -> Promise<String>) =
    scope.promise(signal) {
        awaitAbortable { owned -> request(owned) }
    }
```

- Create one `JsTaskScope(parent)` per component or module. Register `scope.dispose` with the host via `scope.bind { dispose -> register(dispose) }`. Disposing cancels its children, leaving its parent and siblings active.
- An incoming `AbortSignal` cancels only the associated task. `awaitAbortable` creates its own controller for a new request. Cancellation of an ordinary await does not abort an existing shared request.
- Use `scope.listener<T>(onError) { value -> ... }` only for hosts discarding results. For a promise-aware host, return the result of `scope.promise { ... }` directly.
- `flow.asAsyncIterable(scope)` creates a cold iterator per consumer. `iterable.asFlow()` closes the upstream iterator on early termination. An uncooperative producer can delay cleanup.
- A single Kotlin link graph shares each library once. Independent final links can have independent dispatchers.

The archive contains the license and component notices.
