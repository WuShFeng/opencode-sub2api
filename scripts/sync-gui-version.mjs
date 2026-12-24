import { readFile, writeFile } from "node:fs/promises"

const root = new URL("../", import.meta.url)
const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"))
if (typeof pkg.version !== "string" || !pkg.version) throw new Error("package.json has no version")

const manifestURL = new URL("gui/plugin.toml", root)
const manifest = await readFile(manifestURL, "utf8")
const pattern = /^version\s*=\s*"[^"]*"/m
if (!pattern.test(manifest)) throw new Error("gui/plugin.toml has no version field")
const next = manifest.replace(pattern, `version = "${pkg.version}"`)
if (next !== manifest) await writeFile(manifestURL, next)
