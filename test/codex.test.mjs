import assert from "node:assert/strict"
import { test } from "node:test"
import { createCodexVersion } from "../dist/codex.js"

test("Codex version lookup retries failures, coalesces calls and expires after 24 hours", async (t) => {
  const codexVersion = createCodexVersion()
  t.mock.timers.enable({ apis: ["Date"], now: 1 })
  const registry = t.mock.method(globalThis, "fetch", async () => Response.json({ version: "0.182.0" }))
  registry.mock.mockImplementationOnce(() => { throw new DOMException("timeout", "TimeoutError") })
  registry.mock.mockImplementationOnce(() => Response.json({ version: "0.181.0-beta.1" }), 1)
  let cancelled = 0
  registry.mock.mockImplementationOnce(
    () => ({ ok: false, body: { cancel: async () => { cancelled++ } } }),
    2,
  )
  for (let i = 0; i < 3; i++) assert.equal(await codexVersion(), "0.179.0")
  assert.equal(cancelled, 1)

  assert.deepEqual(await Promise.all([codexVersion(), codexVersion()]), ["0.182.0", "0.182.0"])
  const [url, options] = registry.mock.calls[3].arguments
  assert.equal(url, "https://registry.npmjs.org/@openai%2Fcodex/latest")
  assert.equal(new Headers(options.headers).has("Authorization"), false)
  registry.mock.mockImplementation(() => Response.json({ version: "0.183.0" }))
  t.mock.timers.tick(86_399_999)
  assert.equal(await codexVersion(), "0.182.0")
  assert.equal(registry.mock.callCount(), 4)
  t.mock.timers.tick(1)
  assert.equal(await codexVersion(), "0.183.0")
})
