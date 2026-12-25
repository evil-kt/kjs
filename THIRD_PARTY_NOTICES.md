# Third-party components

The kjs source is distributed under the [Apache License 2.0](LICENSE). Bundled components retain their own copyright notices and license terms.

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

The CLI and the local `@evil-kt/stdlib` package include a rebuild of the
[Kotlin 2.5.0 standard library](https://github.com/JetBrains/kotlin/tree/v2.5.0/libraries/stdlib).
Copyright JetBrains s.r.o. and Kotlin contributors. Apache License 2.0.
The [source lock](compiler/stdlib/sources.json) lists supplemental files
and hashes. kjs replaces the JS implementations of ArrayList, HashMap,
LinkedHashMap, HashSet and LinkedHashSet. It also changes array type checks,
Map and Set factories, collection views and their JS bindings.
See the [runtime notice](packages/stdlib/NOTICE).

## Optional coroutine package

The [coroutine package](packages/coroutines) bundles unmodified Kotlin/JS
libraries. Its [artifact lock](packages/coroutines/artifacts.lock.json)
records their SHA-256 digests. The [notice](packages/coroutines/NOTICE) and
Apache License 2.0 are included in the tarball.

| Component | Source | License |
| --- | --- | --- |
| kotlinx.coroutines 1.10.2 | [Kotlin](https://github.com/Kotlin/kotlinx.coroutines) | Apache-2.0 |
| kotlinx.atomicfu 0.26.1 | [Kotlin](https://github.com/Kotlin/kotlinx-atomicfu) | Apache-2.0 |
| Kotlin DOM API compatibility 2.5.0 | [JetBrains Kotlin](https://github.com/JetBrains/kotlin) | Apache-2.0 |

## Archived experiments

The [Gradle Wrapper](experiments/query/idea/gradle/wrapper) in the original IDEA experiment comes from [Gradle](https://github.com/gradle/gradle) under Apache-2.0. Its scripts and JAR retain their upstream notices.
