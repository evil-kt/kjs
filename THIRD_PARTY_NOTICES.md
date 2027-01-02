# Third-party components

The kjs source is distributed under the [Apache License 2.0](LICENSE). Bundled components retain their own copyright notices and license terms.

## Kotlin MultiRuntime

The CLI and IntelliJ plugin include classes compiled from selected [KMR](https://github.com/evil-kt/kmr) sources under the Apache License 2.0. The kjs source tree preserves the original license and the selected source digest under `vendor/kmr/`. Only the CLI editor import uses KMR's version-specific K2 bridge.

## WebStorm plugin

The WebStorm plugin includes selected Kotlin 2.5.0 compiler classes and editor code from JetBrains Kotlin and IntelliJ Community, adapted by KSharp. The [source inventory](experiments/webstorm/vendor/kotlin/README.md) identifies the upstream revisions. The plugin bundles the [Apache 2.0 license](experiments/webstorm/vendor/kotlin/licenses/Apache-2.0.txt) and [notices](experiments/webstorm/vendor/kotlin/licenses/NOTICE.txt) in `fir.jar`.

## Example packages

The [KVUE example package](examples/kvue-vite/vendor) contains unmodified Maven artifacts. The [artifact lock](packages/kvue/artifacts.lock.json) records their versions and SHA-256 digests. The [packaging script](packages/kvue/pack.mjs) verifies each file.

| Component | Source | License |
| --- | --- | --- |
| KVUE and KVUI 0.0.2 | [KVUE](https://central.sonatype.com/namespace/com.icecreamqaq.kvue) | Apache-2.0 |
| KotlinPoet and KotlinPoet KSP 2.4.0 | [Square KotlinPoet](https://github.com/square/kotlinpoet) | Apache-2.0 |
| Kotlin DOM API compatibility 2.5.0 | [JetBrains Kotlin](https://github.com/JetBrains/kotlin) | Apache-2.0 |

KVUE includes the following notice in its JARs.

> KVUE
> Copyright 2026 IceCream and the KVUE contributors
>
> KVUE software and original code examples are licensed under the
> Apache License, Version 2.0. See LICENSE.
>
> Original documentation prose has separate terms in docs/LICENSE.md.
> Third-party materials, logos and optional compiler assets retain their
> respective terms. See THIRD-PARTY-NOTICES.md for attribution and scope.

The [records and lookup examples](examples/klib) include code from the Kotlin/JS standard library, distributed by JetBrains under Apache-2.0.

## Kotlin/JS runtime

The `@evil-kt/stdlib` package includes a rebuild of the
[Kotlin 2.5.0 standard library](https://github.com/JetBrains/kotlin/tree/v2.5.0/libraries/stdlib).
Copyright JetBrains s.r.o. and Kotlin contributors. Apache License 2.0.
The [source lock](compiler/stdlib/sources.json) lists supplemental files
and hashes. kjs replaces the JS implementations of ArrayList, HashMap,
LinkedHashMap, HashSet and LinkedHashSet. It also changes array type checks,
Map and Set factories, collection views and their JS bindings.
See the [runtime notice](packages/stdlib/NOTICE).

## Optional coroutine libraries

The `@evil-kt/coroutines` npm package includes these unmodified Kotlin/JS
libraries, the compiled kjs adapters and the [notice](packages/coroutines/NOTICE).
The [artifact lock](packages/coroutines/artifacts.lock.json) records their upstream digests.

| Component | Source | License |
| --- | --- | --- |
| kotlinx.coroutines 1.10.2 | [Kotlin](https://github.com/Kotlin/kotlinx.coroutines) | Apache-2.0 |
| kotlinx.atomicfu 0.26.1 | [Kotlin](https://github.com/Kotlin/kotlinx-atomicfu) | Apache-2.0 |
| Kotlin DOM API compatibility 2.5.0 | [JetBrains Kotlin](https://github.com/JetBrains/kotlin) | Apache-2.0 |

## Archived experiments

The [Gradle Wrapper](experiments/query/idea/gradle/wrapper) in the original IDEA experiment comes from [Gradle](https://github.com/gradle/gradle) under Apache-2.0. Its scripts and JAR retain their upstream notices.
