import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { unzipSync, zipSync } from "fflate"

// GPG must never use the operator's default keyring. Neither the passphrase
// nor the Central token is passed via command-line arguments or child env.
export function withKeyring(action) {
  const home = mkdtempSync(join(tmpdir(), "kjs-gpg-"))
  const env = {PATH:process.env.PATH, HOME:home, GNUPGHOME:home, LANG:"C"}
  const options = ["--no-options", "--homedir", home, "--batch", "--no-tty", "--pinentry-mode", "loopback"]
  function gpg(args, input) {
    const result = spawnSync("gpg", [...options, ...args], {input, env, timeout:60_000})
    if (result.error) throw result.error
    if (result.status !== 0) throw Error("GPG " + args[0] + " failed. Check the signing key and passphrase.")
    return result.stdout
  }
  try {
    return action(gpg, home)
  } finally {
    spawnSync("gpgconf", ["--homedir", home, "--kill", "gpg-agent"], {env, timeout:10_000})
    rmSync(home, {recursive:true, force:true})
  }
}

export function signPublication({files, artifacts}, {SIGNING_KEY:key, SIGNING_PASSWORD:password}) {
  if (!key?.includes("-----BEGIN PGP PRIVATE KEY BLOCK-----") || !password || /[\r\n]/.test(password))
    throw Error("Set SIGNING_KEY to an armored private key and SIGNING_PASSWORD to its passphrase")
  return withKeyring((gpg, home) => {
    gpg(["--import"], key)
    const listing = gpg(["--with-colons", "--fingerprint", "--list-secret-keys"]).toString()
    if (listing.match(/^sec:/gm)?.length !== 1) throw Error("Supply exactly one signing key")
    const primary = listing.split("\n").find(line => line.startsWith("fpr:"))?.split(":")[9]
    assert.match(primary, /^[0-9A-F]{40,64}$/)
    const data = join(home, "artifact")
    const signature = join(home, "signature.asc")
    const entries = {...files}
    for (const file of artifacts) {
      writeFileSync(data, files[file])
      entries[file + ".asc"] = gpg(["--detach-sign", "--local-user", primary, "--passphrase-fd", "0",
        "--armor", "--output", "-", data], password + "\n")
    }
    const bytes = zipSync(entries)
    const unpacked = unzipSync(bytes)
    assert.deepEqual(Object.keys(unpacked).sort(), Object.keys(entries).sort())
    for (const [file, content] of Object.entries(files)) {
      assert.ok(content.equals(unpacked[file]), "Changed bytes in bundle: " + file)
    }
    for (const file of artifacts) {
      writeFileSync(data, unpacked[file])
      writeFileSync(signature, unpacked[file + ".asc"])
      const status = gpg(["--verify", "--status-fd", "1", signature, data]).toString()
      // A signing subkey is valid if its primary fingerprint matches.
      assert.ok(status.split("\n").some(line => line.startsWith("[GNUPG:] VALIDSIG ") &&
        line.split(" ").includes(primary)), "Invalid signature: " + file)
    }
    return bytes
  })
}
