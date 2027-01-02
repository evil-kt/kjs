#!/usr/bin/env bash
# Test against the same CLI and stdlib archives that will be published.
set -euo pipefail
: "${KJS_PACKAGES:?Set KJS_PACKAGES to the verified npm artifact directory}"
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/kjs-webstorm.XXXXXX")
version=$(node -p "require('./package.json').version")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1

download() {
  local url=$1 file=$2 hash=$3
  curl --fail --location --silent --show-error --retry 4 --retry-all-errors --max-time 600 "$url" -o "$file"
  printf '%s  %s\n' "$hash" "$file" | shasum -a 256 -c -
}

if [[ -z "${WEBSTORM_HOME:-}" ]]; then
  download https://download.jetbrains.com/webstorm/WebStorm-2026.3.tar.gz "$work/webstorm.tar.gz" \
    62b78a642d8962b43bf420558fa1fcbbee039d03d690d7e73f02c1450c8b5982
  WEBSTORM_HOME="$work/webstorm"
  mkdir "$WEBSTORM_HOME"
  tar -xzf "$work/webstorm.tar.gz" --strip-components=1 -C "$WEBSTORM_HOME"
fi
info="$WEBSTORM_HOME/product-info.json"
jbr="$WEBSTORM_HOME/jbr"
if [[ -f "$WEBSTORM_HOME/Resources/product-info.json" ]]; then
  info="$WEBSTORM_HOME/Resources/product-info.json"
  jbr="$WEBSTORM_HOME/jbr/Contents/Home"
fi
node -e 'const info = require(process.argv[1]); require("node:assert/strict").equal(info.productCode+"-"+info.buildNumber,"WS-263.7307.202")' "$info"
if [[ -z "${KJS_GRADLE_BIN:-}" ]]; then
  download https://downloads.gradle.org/distributions/gradle-9.7.1-bin.zip "$work/gradle.zip" \
    acd53f1edaf02f1a8ff99879f8a34b302661a057d9b063ae9e35b552f804d20a
  unzip -q "$work/gradle.zip" -d "$work"
  KJS_GRADLE_BIN="$work/gradle-9.7.1/bin/gradle"
fi

# Exercise FIR with the real CLI and stdlib before either package is public.
mkdir "$work/sample"
(
  cd "$KJS_PACKAGES"
  cli="evil-kt-kjs-$version.tgz"
  stdlib=(evil-kt-stdlib-"$version"-*.tgz)
  [[ ${#stdlib[@]} == 1 ]]
  shasum -a 256 -c "$cli.sha256" "${stdlib[0]}.sha256"
  cp "$cli" "${stdlib[0]}" "$work/sample/"
  cd "$work/sample"
  echo '{"name":"kjs-webstorm-smoke","private":true,"type":"module"}' > package.json
  echo '{"name":"smoke","platform":"browser"}' > kotlin.json
  npm install --ignore-scripts --no-audit --no-fund ./*.tgz
)
"$KJS_GRADLE_BIN" --no-daemon --max-workers=2 --console=plain -p experiments/webstorm \
  -PwebstormHome="$WEBSTORM_HOME" -PkjsSample="$work/sample" \
  clean test --tests '*.testKotlinAndVue' --tests '*.testVueScriptDetection' \
  --tests '*.testKotlinEditor' --tests '*.testReexportedDeclarations' buildPlugin

verifier_sha=d6cc1c1f17761bb5efff187f98b63fb792c7ef2a2fb9202bb5dbea05ebc02bfa
if [[ -z "${PLUGIN_VERIFIER:-}" ]]; then
  PLUGIN_VERIFIER="$work/verifier.jar"
  download https://repo.maven.apache.org/maven2/org/jetbrains/intellij/plugins/verifier-cli/1.411/verifier-cli-1.411-all.jar \
    "$PLUGIN_VERIFIER" "$verifier_sha"
else
  printf '%s  %s\n' "$verifier_sha" "$PLUGIN_VERIFIER" | shasum -a 256 -c -
fi
# This GitHub ZIP uses the product name in its ID. Skip only the Marketplace
# ID naming rule. webstorm-release.mjs checks the exact ID before upload.
"$jbr/bin/java" -Xmx2500m -jar "$PLUGIN_VERIFIER" check-plugin \
  "experiments/webstorm/build/distributions/kjs-webstorm-$version.zip" "$WEBSTORM_HOME" \
  -runtime-dir "$jbr" -offline -submission-type new -mute TemplateWordInPluginId \
  -verification-reports-dir "$work/report"
# The verifier can exit successfully even when a descriptor was rejected.
grep -Fx 'Compatible' "$work/report/WS-263.7307.202/plugins/com.evil-kt.kjs.webstorm/$version/verification-verdict.txt"
node scripts/webstorm-release.mjs
