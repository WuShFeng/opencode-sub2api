import assert from "node:assert/strict"
import { test } from "node:test"
import { createCodexVersion } from "../dist/codex.js"

test("Codex lookup falls back on failure, then shares and caches a successful retry", async (t) => {
  const codexVersion = createCodexVersion()
  const registry = t.mock.method(globalThis, "fetch", async () => Response.json({ version: "0.182.0" }))
  registry.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }))

  assert.equal(await codexVersion(), "0.179.0")
  assert.deepEqual(await Promise.all([codexVersion(), codexVersion()]), ["0.182.0", "0.182.0"])
  assert.equal(await codexVersion(), "0.182.0")
  assert.equal(registry.mock.callCount(), 2)
  assert.equal(new Headers(registry.mock.calls[1].arguments[1].headers).has("Authorization"), false)
})
