# @evil-kt/stdlib

Shared Kotlin/JS runtime for libraries built with kjs, Kotlin 2.5.0, ES modules and ES2015 output. Install the matching version once in the application. Libraries declare it as a peer.

The public JS API includes Kotlin's Pair constructor. Generated Kotlin modules also import compiler-specific symbols. These names are internal to the matching compiler build. Do not import them by hand.

The package includes the original Kotlin/JS KLIB so producers can compile against the same standard library. Node and Vite load the ESM entry only.

The internal `@evil-kt/stdlib/per-file` entry adapts Kotlin's lazy class accessors to the same constructors as the main entry. Both link modes use a single runtime.

Named ESM imports allow Vite to remove unused runtime classes along with their metadata and initializers. No consumer plugin is required. Use an ES2015-compatible host. Importing the entire namespace and enumerating it, or using Node without a bundler, loads the full runtime.
