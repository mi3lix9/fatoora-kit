/**
 * Smoke test on React Native: bundles `scripts/smoke/hermes/` with Metro and Expo's Babel preset (as an
 * Expo app does) against the packed `fatoora-kit`, then runs it on the Hermes CLI. It runs the POS entry,
 * `fatoora-kit/invoice`, and the offline-signing entry, `fatoora-kit/device`, including a real signature. Only TextEncoder/TextDecoder are polyfilled, because Hermes 0.13 (the last
 * Linux/macOS CLI release) predates them; there is no Buffer, crypto or WebAssembly.
 *
 *   bun run build && bun scripts/smoke-hermes.ts
 *
 * The first run installs Metro, the Babel preset and Hermes into a cache folder (a few minutes).
 */
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir, platform } from "node:os"
import { join } from "node:path"
import { deviceFixture } from "./smoke/device-fixture.ts"

const root = join(import.meta.dir, "..")
const os = platform() === "darwin" ? "darwin" : platform() === "linux" ? "linux" : undefined
if (os === undefined) {
  console.log(`skipped: no Hermes CLI build for ${platform()}`)
  process.exit(0)
}

const work = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "fatoora-kit-hermes-smoke")
mkdirSync(work, { recursive: true })
const run = (cmd: string, args: ReadonlyArray<string>) => execFileSync(cmd, args, { cwd: work, stdio: "pipe" }).toString()

// Toolchain, once. Versions match the Expo app this was written for (Expo 58).
if (!existsSync(join(work, "node_modules", "metro"))) {
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "fatoora-kit-hermes-smoke", private: true }))
  run("npm", ["i", "--silent", "metro@0.83", "metro-config@0.83", "babel-preset-expo@58.0.10", "@babel/core@7"])
}
const hermes = join(work, "hermes-cli", "hermes")
if (!existsSync(hermes)) {
  mkdirSync(join(work, "hermes-cli"), { recursive: true })
  const url = `https://github.com/facebook/hermes/releases/download/v0.13.0/hermes-cli-${os}.tar.gz`
  writeFileSync(join(work, "hermes-cli.tar.gz"), new Uint8Array(await (await fetch(url)).arrayBuffer()))
  run("tar", ["xzf", "hermes-cli.tar.gz", "-C", "hermes-cli"])
}

// The package as published, plus its peer dependency.
for (const f of readdirSync(work)) if (f.startsWith("fatoora-kit-") && f.endsWith(".tgz")) rmSync(join(work, f))
execFileSync("npm", ["pack", "--silent", "--pack-destination", work], { cwd: root, stdio: "pipe" })
const tgz = readdirSync(work).find((f) => f.startsWith("fatoora-kit-") && f.endsWith(".tgz"))!
run("npm", ["i", "--silent", "--no-save", `./${tgz}`, "effect@4.2.1"])

cpSync(join(root, "scripts/smoke/hermes"), work, { recursive: true })
writeFileSync(join(work, "fixture.js"), `module.exports = ${JSON.stringify(await deviceFixture())}`)
run("npx", ["metro", "build", "index.js", "--config", "metro.config.js", "--platform", "android", "--minify", "false", "--reset-cache", "--out", "bundle.js"])
const output = execFileSync(hermes, ["-w", "bundle.js"], { cwd: work }).toString().trim()
console.log(output)
const expected = ["OK", "qr 32.20 4.20", "DEVICE OK", "device icv 1 hash 44 tags 1-9", "device xml true"]
if (!expected.every((line) => output.split("\n").includes(line))) throw new Error("Hermes smoke failed")
console.log("hermes smoke ok")
