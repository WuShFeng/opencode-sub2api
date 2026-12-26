// Run with Node 24: npm run build && node --test
import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"
import { test } from "node:test"
import plugin from "../dist/index.js"

const gateway = "https://example.test/v1"
const list = {
  data: [
    { id: "gpt-test" },
    { id: "claude-only" },
    { id: "gpt-image-1" },
    { id: "gpt-image-2" },
  ],
}
const manifest = {
  models: [
    {
      slug: "gpt-test",
      max_context_window: 872_000,
      supported_reasoning_levels: ["high", "max"],
      service_tiers: [{ id: "priority" }],
    },
    { slug: "manifest-only" },
  ],
}
const withoutFast = { models: [{ slug: "gpt-test", supported_reasoning_levels: ["low"] }] }
const billing = { effective_rate_multiplier: 1.5 }
const devData = {
  models: {
    "gpt-test": {
      cost: {
        text: {
          input: { price: 2, overrides: [{ when: { context: { gt: 272_000 } }, price: 4 }] },
          output: { price: 3 },
        },
      },
    },
    "gpt-image-2": { release_date: "2026-02-01" },
  },
}
const credential = async ({ id }) => ({ type: "key", key: `key-${id}` })
const call = { error: (type) => ({ type }) }

async function fixture(t, resolve = credential) {
  const accounts = new Map(["a", "b"].map((id) => [id, { type: "credential", id, label: "Sub2API", method: "key" }]))
  const storage = new Map()
  const pending = []
  const reload = t.mock.fn(async () => {})
  const registry = t.mock.fn(async () => Response.json({ version: "0.180.1" }))
  let active = "a"
  let transform, transformModels, handlers, send, cleanup

  t.mock.timers.enable({ apis: ["setInterval"] })
  t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    if (url.startsWith("https://registry.npmjs.org/")) return registry()
    if (url.startsWith("https://models.dev/")) return Response.json(devData)
    const routes = { "/models": "list", "/sub2api/billing": "billing" }
    const path = url.slice(gateway.length)
    const source = path.startsWith("/models?format=codex") ? "manifest" : routes[path]
    const request = Promise.withResolvers()
    pending.push({ source, signal, resolve: request.resolve })
    return request.promise
  })

  // Keep a response across a switch to simulate a gateway that ignores cancellation.
  const take = (source) => {
    const index = pending.findIndex((r) => r.source === source && !r.signal.aborted)
    assert.notEqual(index, -1, `expected a pending ${source} request`)
    const [request] = pending.splice(index, 1)
    return (data, status = 200) => request.resolve(Response.json(data, { status }))
  }
  const reply = (source, data, status) => take(source)(data, status)
  const provider = () => {
    let value
    transform({ add: (item) => { value = item } })
    return value
  }
  const notify = async (type, id = active) => {
    const data = type === "integration.updated" ? {} : { integrationID: "sub2api", credentialID: id }
    send({ type, data })
    await setImmediate()
  }

  const ctx = {
    options: { baseURL: gateway, refreshMs: 5000 },
    integration: {
      transform: (fn) => fn({ update() {}, method: { update() {} } }),
      get: async () => ({ data: { connections: [...accounts.values()] } }),
      connection: { active: async () => accounts.get(active), resolve },
    },
    storage: {
      get: async (key) => storage.has(key) ? JSON.parse(storage.get(key)) : undefined,
      set: async (key, value) => storage.set(key, JSON.stringify(value)),
      remove: async (key) => storage.delete(key),
    },
    rpc: {
      register: async (_, methods) => {
        handlers = methods
        return { events: { emit: async () => {} } }
      },
    },
    provider: { transform: (fn) => { transform = fn }, reload },
    model: { transform: (fn) => { transformModels = fn } },
    event: {
      subscribe: ({ signal }) => new ReadableStream({
        start(controller) {
          send = (event) => controller.enqueue(event)
          signal.addEventListener("abort", () => controller.close(), { once: true })
        },
      }),
    },
  }

  // Each setup gets fresh plugin state; only the host's JSON store survives.
  const restart = async () => {
    await cleanup?.()
    cleanup = undefined
    reload.mock.resetCalls()
    void plugin.setup(ctx).then((dispose) => { cleanup = dispose })
    await setImmediate()
  }
  t.after(() => cleanup?.())
  await restart()
  return {
    accounts, storage, reload, registry, restart, notify, provider, take, reply,
    ready: () => !!cleanup,
    model: (id) => provider().models.find((model) => model.id === id),
    transformModels: (editor) => transformModels(editor),
    images: () => handlers.images({}, call),
    selectImage: (account, model) => handlers.selectImage({ account, model }, call),
    async switchTo(id) {
      active = id
      await notify("credential.switched")
    },
    async tick() {
      t.mock.timers.tick(5000)
      await setImmediate()
    },
    async populate(listed = list, tiers = manifest) {
      reply("list", listed)
      reply("manifest", tiers)
      reply("billing", billing)
      await setImmediate()
      assert.equal(!!cleanup, true)
      return provider()
    },
  }
}

for (const first of ["list", "manifest"]) {
  test(`cold start publishes one complete catalog when ${first} arrives first`, async (t) => {
    const f = await fixture(t)
    const sources = { list, manifest }
    const second = first === "list" ? "manifest" : "list"
    f.reply(first, sources[first])
    await setImmediate()
    assert.equal(f.ready(), false)
    assert.deepEqual(f.provider().models, [])
    assert.equal((await f.images()).type, "unavailable")
    assert.equal(f.reload.mock.callCount(), 0)

    const published = Promise.withResolvers()
    f.reload.mock.mockImplementationOnce(() => published.promise)
    f.reply(second, sources[second])
    await setImmediate()
    assert.equal(f.ready(), false)
    assert.equal(f.reload.mock.callCount(), 1)
    published.resolve()
    await setImmediate()
    assert.equal(f.ready(), true)
    assert.deepEqual(f.provider().models.map(({ id }) => id), [
      "gpt-test", "gpt-test-fast", "claude-only", "gpt-image-2", "gpt-image-1",
    ])
    const fast = f.model("gpt-test-fast")
    assert.equal(fast.modelID, "gpt-test")
    assert.equal(fast.settings.serviceTier, "priority")
    assert.deepEqual(fast.experimental.speed, { base: "gpt-test", id: "fast", faster: true })
    assert.deepEqual(fast.variants.map(({ id }) => id), ["high", "max"])
  })
}

for (const failed of ["list", "manifest"]) {
  test(`cold start falls back without caching a partial catalog on ${failed} failure`, async (t) => {
    t.mock.method(console, "error", () => {})
    const f = await fixture(t)
    f.reply(failed, {}, 503)
    await setImmediate()
    assert.equal(f.ready(), false)
    if (failed === "list") f.reply("manifest", manifest)
    else f.reply("list", list)
    await setImmediate()
    assert.equal(f.ready(), true)
    assert.ok(f.model("gpt-test"))
    assert.equal(!!f.model("gpt-test-fast"), failed === "list")
    assert.equal(f.storage.size, 0)
  })
}

test("an integration event takes over startup from a stalled credential lookup", async (t) => {
  const first = Promise.withResolvers()
  const resolve = t.mock.fn(credential)
  resolve.mock.mockImplementationOnce(() => first.promise)
  const f = await fixture(t, resolve)
  await f.notify("integration.updated")
  f.reply("list", list)
  await f.notify("credential.updated")
  assert.equal(f.ready(), false)
  assert.deepEqual(f.provider().models, [])
  f.reply("manifest", manifest)
  await setImmediate()
  assert.equal(f.ready(), true)
  first.resolve({ type: "key", key: "outdated" })
  await setImmediate()
  assert.ok(f.model("gpt-test-fast"))
})

test("a context pricing threshold does not shorten the gateway context window", async (t) => {
  const f = await fixture(t)
  await f.populate()
  const raw = f.model("gpt-test-fast")
  assert.equal(raw.cost[0].input, 3)
  const input = raw.cost[1].tier.size
  const { output } = raw.limit
  const capped = { ...raw, limit: { input, output, context: input + output } }
  f.transformModels({
    provider: { get: () => ({ models: new Map([[raw.id, raw]]) }) },
    list: () => [capped],
    update: (_, id, edit) => {
      assert.equal(id, raw.id)
      edit(capped)
    },
  })
  assert.deepEqual(capped.limit, { context: 872_000, output })
})

test("restart restores Fast before network replies and refreshes both sources together", async (t) => {
  const f = await fixture(t)
  const original = await f.populate()
  const version = Promise.withResolvers()
  f.registry.mock.mockImplementationOnce(() => version.promise)
  await f.restart()
  assert.equal(f.ready(), true)
  assert.deepEqual(f.provider(), original)

  version.resolve(Response.json({ version: "0.180.1" }))
  await setImmediate()
  f.reply("manifest", withoutFast)
  f.reply("billing", { effective_rate_multiplier: 2 })
  await f.tick()
  assert.deepEqual(f.provider(), original)
  f.reply("list", { data: [{ id: "gpt-test" }, { id: "gpt-new" }] })
  await setImmediate()
  assert.equal(f.model("gpt-test-fast"), undefined)
  assert.equal(f.model("claude-only"), undefined)
  assert.ok(f.model("gpt-new"))
  assert.equal(f.model("gpt-test").cost[0].input, 4)

  const updated = f.provider()
  await f.restart()
  assert.equal(f.ready(), true)
  assert.deepEqual(f.provider(), updated)
})

test("an outage cannot republish a rolled-back Fast removal or overwrite the cache", async (t) => {
  t.mock.method(console, "error", () => {})
  const f = await fixture(t)
  const original = await f.populate()
  await f.restart()
  f.reply("list", list)
  f.reply("billing", billing)
  await setImmediate()
  f.reload.mock.mockImplementationOnce(async () => { throw new Error("reload failed") })
  f.reply("manifest", withoutFast)
  await setImmediate()
  assert.equal(f.reload.mock.callCount(), 2)
  assert.deepEqual(f.provider(), original)

  await f.tick()
  for (const source of ["list", "manifest", "billing"]) f.reply(source, {}, 503)
  await setImmediate()
  assert.equal(f.reload.mock.callCount(), 2)
  assert.deepEqual(f.provider(), original)
  await f.restart()
  assert.deepEqual(f.provider(), original)
})

test("refresh retains the last list on failure and applies real tier changes", async (t) => {
  t.mock.method(console, "error", () => {})
  const f = await fixture(t)
  await f.populate()
  await f.restart()
  f.reply("list", {}, 503)
  f.reply("manifest", withoutFast)
  await setImmediate()
  assert.ok(f.model("claude-only"))
  assert.equal(f.model("gpt-test-fast"), undefined)
  const updated = f.provider()
  await f.restart()
  assert.deepEqual(f.provider(), updated)
  await f.populate(list, withoutFast)
  assert.equal(f.reload.mock.callCount(), 1)

  await f.tick()
  f.reply("manifest", manifest)
  await setImmediate()
  assert.ok(f.model("gpt-test-fast"))
})

test("the cache excludes secrets and rejects changed keys and tampered records", async (t) => {
  let key = "private-key"
  const f = await fixture(t, async () => ({ type: "key", key }))
  const google = { id: "gemini-demo", headers: { Authorization: `Bearer ${key}` }, body: "private-body" }
  await f.populate({ data: [...list.data, google] })
  assert.equal(f.storage.size, 1)
  assert.doesNotMatch(JSON.stringify([...f.storage]), /private-key|example\.test|Authorization|private-body/)
  await f.restart()
  assert.equal(f.model(google.id).settings.baseURL, "https://example.test/v1beta")

  key = "rotated-key"
  await f.restart()
  assert.equal(f.ready(), false)
  assert.deepEqual(f.provider().models, [])
  await f.populate()
  const [[slot, record]] = f.storage
  f.storage.set(slot, record.replace("gpt-test", "tampered"))
  await f.restart()
  assert.equal(f.ready(), false)
  assert.deepEqual(f.provider().models, [])
  await f.populate()
})

test("account switches isolate late responses, image choices and stored catalogs", async (t) => {
  const key = { type: "key", key: "shared-key" }
  const pending = Promise.withResolvers()
  const f = await fixture(t, async ({ id }) => id === "a" ? key : pending.promise)
  await f.populate()
  const [slotA] = f.storage.keys()
  const a = await f.images()
  await f.selectImage(a.account, "gpt-image-1")
  await f.restart()
  assert.equal((await f.images()).current, "gpt-image-1")
  const restoredA = f.provider()

  f.reply("list", list)
  const late = f.take("manifest")
  await f.switchTo("b")
  late(withoutFast)
  await setImmediate()
  assert.deepEqual(f.provider().models, [])
  assert.equal((await f.images()).type, "unavailable")
  pending.resolve(key)
  await setImmediate()
  assert.deepEqual(f.provider().models, [])
  const b = await f.populate({ data: [...list.data, { id: "gpt-b" }] })
  assert.equal(b.sourceConnection.id, "b")
  assert.equal((await f.images()).current, "gpt-image-2")
  assert.equal((await f.selectImage(a.account, "gpt-image-1")).type, "stale")

  await f.switchTo("a")
  assert.deepEqual(f.provider(), restoredA)
  await f.switchTo("b")
  assert.deepEqual(f.provider(), b)
  f.accounts.delete("a")
  await f.notify("credential.updated", "a")
  assert.equal(f.storage.has(slotA), false)
  assert.equal(f.storage.has(a.account), false)
  await f.restart()
  assert.deepEqual(f.provider(), b)
})
