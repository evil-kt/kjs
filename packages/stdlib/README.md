# @evil-kt/stdlib

Shared Kotlin/JS runtime for libraries built with kjs, Kotlin 2.5.0, ES modules and ES2015 output. Install `@evil-kt/kjs` in your application. kjs selects the exact version of this package from the configured npm registry when a Kotlin platform is enabled in `kotlin.json`.

The public JS API includes Kotlin's Pair constructor. Generated Kotlin modules also import compiler-specific symbols. These names are internal to the matching compiler build. Do not import them by hand.

The package includes a KLIB built from Kotlin 2.5.0 with the `kjs-js-collections-v2` ABI.
ArrayList uses native Array storage. HashMap and LinkedHashMap extend Map,
and HashSet and LinkedHashSet extend Set. The two JavaScript view methods
on each native collection return the original instance. Rebuild libraries
using the earlier array-only ABI before switching to this package.
The ESM entry comes from this same KLIB. kjs emits per-file ESM by default
and all native ESM modules share these constructors. kjs checks the runtime
ABI and file hashes. The application's JS bundler selects the final exports.

Builds with `kjsStdlib.unitCompletion: 1` let kjs resolve exported suspend
functions returning Unit directly with `undefined`. Existing KLIBs and
previously linked consumers keep their calling convention.

The internal `@evil-kt/stdlib/per-file` entry adapts Kotlin's lazy class accessors to the same constructors as the main entry. Both link modes use a single runtime.

Named ESM imports allow Vite to remove unused runtime classes along with their metadata and initializers. No consumer plugin is required. Use an ES2015-compatible host. Importing the entire namespace and enumerating it, or using Node without a bundler, loads the full runtime.
