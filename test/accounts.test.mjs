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
const manifestLow = { models: [{ slug: "gpt-test", supported_reasoning_levels: ["low"] }] }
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
const manifestPath = (path) => path.startsWith("/models?")
const credential = async ({ id }) => ({ type: "key", key: `key-${id}` })
const call = { error: (type, message, data) => ({ type, message, data }) }

async function fixture(t, resolve = credential) {
  const accounts = new Map(["a", "b"].map((id) => [id, { type: "credential", id, label: "Sub2API", method: "key" }]))
  const requests = []
  const storage = new Map()
  const handlers = {}
  const reload = t.mock.fn(async () => {})
  let active = "a"
  let transform, transformModels, send, cleanup
  const registry = t.mock.fn(async () => Response.json({ version: "0.180.1" }))
  t.mock.timers.enable({ apis: ["setInterval"] })
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://registry.npmjs.org/@openai%2Fcodex/latest") return registry()
    if (url.startsWith("https://models.dev/")) return Response.json(devData)
    const { promise, resolve } = Promise.withResolvers()
    const request = {
      path: url.slice(gateway.length),
      signal: init?.signal,
      done: false,
      reply(data, status = 200) {
        request.done = true
        resolve(Response.json(data, { status }))
      },
    }
    requests.push(request)
    return promise
  })

  const ctx = {
    options: { baseURL: gateway, refreshMs: 5000 },
    integration: {
      transform: (fn) => fn({ update() {}, method: { update() {} } }),
      get: async () => ({ data: { connections: [...accounts.values()] } }),
      connection: { active: async () => accounts.get(active), resolve },
    },
    rpc: {
      register: async (_, value) => {
        Object.assign(handlers, value)
        return { events: { emit: async () => {} } }
      },
    },
    storage: {
      get: async (key) => storage.has(key) ? JSON.parse(storage.get(key)) : undefined,
      set: async (key, value) => storage.set(key, JSON.stringify(value)),
      remove: async (key) => storage.delete(key),
    },
    provider: {
      transform: (fn) => { transform = fn },
      reload,
    },
    model: { transform: (fn) => { transformModels = fn } },
    event: {
      subscribe: ({ signal } = {}) => new ReadableStream({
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
  const notify = (id, type = "credential.updated") => send({ type, data: { integrationID: "sub2api", credentialID: id } })
  return {
    accounts, storage, requests, notify, restart, reload, registry,
    ready: () => !!cleanup,
    transformModels: (editor) => transformModels(editor),
    reply(match, data, status = 200) {
      const request = requests.find(
        (item) =>
          !item.done &&
          !item.signal?.aborted &&
          (typeof match === "function" ? match(item.path) : item.path === match),
      )
      assert.ok(request, "expected a pending request")
      request.reply(data, status)
    },
    async switchTo(id) {
      active = id
      notify(id, "credential.switched")
      await setImmediate()
    },
    model(id = "gpt-test") {
      let models
      transform({ add: (provider) => { models = provider.models } })
      return models.find((model) => model.id === id)
    },
    images() {
      return handlers.images({}, call)
    },
    selectImage(model, account) {
      return handlers.selectImage({ account, model }, call)
    },
  }
}

async function populate(f, listed = list) {
  f.reply("/models", listed)
  f.reply(manifestPath, manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await setImmediate()
  assert.equal(f.ready(), true)
}

for (const first of ["list", "manifest"]) {
  test(`cold start publishes one complete catalog when ${first} arrives first`, async (t) => {
    const f = await fixture(t)
    const sendList = () => f.reply("/models", list)
    const sendManifest = () => f.reply(manifestPath, manifest)
    if (first === "list") sendList()
    else sendManifest()
    await setImmediate()
    assert.equal(f.ready(), false)
    assert.equal(f.model(), undefined)
    assert.equal((await f.images()).type, "unavailable")
    assert.equal(f.reload.mock.callCount(), 0)

    if (first === "list") sendManifest()
    else sendList()
    await setImmediate()
    assert.equal(f.ready(), true)
    assert.ok(f.model())
    assert.ok(f.model("claude-only"))
    assert.equal(f.model("manifest-only"), undefined)
    const fast = f.model("gpt-test-fast")
    assert.equal(fast.modelID, "gpt-test")
    assert.equal(fast.settings.serviceTier, "priority")
    assert.deepEqual(fast.experimental.speed, { base: "gpt-test", id: "fast", faster: true })
  })
}

test("a credential event takes over startup and a failed manifest leaves only the list", async (t) => {
  t.mock.method(console, "error", () => {})
  const first = Promise.withResolvers()
  const resolve = t.mock.fn(credential)
  resolve.mock.mockImplementationOnce(() => first.promise)
  const f = await fixture(t, resolve)
  await f.switchTo("a")
  f.reply("/models", list)
  await setImmediate()
  assert.equal(f.ready(), false)
  f.reply(manifestPath, {}, 503)
  await setImmediate()
  assert.equal(f.ready(), true)
  first.resolve({ type: "key", key: "outdated" })
  await setImmediate()
  assert.ok(f.model())
  assert.equal(f.model("gpt-test-fast"), undefined)
  assert.equal(f.storage.size, 0)
})

test("loads gateway metadata and restores capped context limits", async (t) => {
  const f = await fixture(t)
  await populate(f)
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
  await populate(f)
  const fast = f.model("gpt-test-fast")
  const version = Promise.withResolvers()
  f.registry.mock.mockImplementationOnce(() => version.promise)
  await f.restart()
  assert.equal(f.ready(), true)
  assert.deepEqual(f.model("gpt-test-fast"), fast)

  version.resolve(Response.json({ version: "0.180.1" }))
  await setImmediate()
  f.reply(manifestPath, manifestLow)
  await setImmediate()
  assert.deepEqual(f.model("gpt-test-fast"), fast)
  f.reply("/models", { data: [{ id: "gpt-test" }, { id: "gpt-new" }] })
  await setImmediate()
  assert.equal(f.model("gpt-test-fast"), undefined)
  assert.deepEqual(f.model("gpt-test").variants.map((variant) => variant.id), ["low"])
  await f.restart()
  assert.ok(f.model("gpt-new"))
  assert.equal(f.model("gpt-test-fast"), undefined)
})

test("an outage cannot republish a rolled-back Fast removal or overwrite the cache", async (t) => {
  const f = await fixture(t)
  t.mock.method(console, "error", () => {})
  await populate(f)
  await f.restart()
  f.reply("/models", list)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await setImmediate()
  f.reload.mock.mockImplementationOnce(async () => { throw new Error("reload failed") })
  f.reply(manifestPath, manifestLow)
  await setImmediate()
  assert.equal(f.reload.mock.callCount(), 2)
  assert.ok(f.model("gpt-test-fast"))

  t.mock.timers.tick(5000)
  await setImmediate()
  f.reply("/models", { error: "unavailable" }, 503)
  f.reply(manifestPath, { error: "unavailable" }, 503)
  f.reply("/sub2api/billing", { error: "unavailable" }, 503)
  await setImmediate()
  assert.equal(f.reload.mock.callCount(), 2)
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  await f.restart()
  assert.ok(f.model("gpt-test-fast"))
})

test("the cache excludes secrets and rejects changed keys and tampered records", async (t) => {
  let key = "private-key"
  const f = await fixture(t, async () => ({ type: "key", key }))
  const google = { id: "gemini-demo", headers: { Authorization: `Bearer ${key}` }, body: "private-body" }
  await populate(f, { data: [...list.data, google] })
  assert.equal(f.storage.size, 1)
  assert.doesNotMatch(JSON.stringify([...f.storage]), /private-key|example\.test|Authorization|private-body/)
  await f.restart()
  assert.equal(f.model(google.id).settings.baseURL, "https://example.test/v1beta")

  key = "rotated-key"
  await f.restart()
  assert.equal(f.ready(), false)
  assert.equal(f.model(), undefined)
  await populate(f)
  const [[slot, record]] = f.storage
  f.storage.set(slot, record.replace("gpt-test", "tampered"))
  await f.restart()
  assert.equal(f.ready(), false)
  assert.equal(f.model(), undefined)
  await populate(f)
})

test("account switches isolate late responses, image choices and stored catalogs", async (t) => {
  const f = await fixture(t, async () => ({ type: "key", key: "shared-key" }))
  await populate(f)
  const [slotA] = f.storage.keys()
  const aPicker = await f.images()
  await f.selectImage("gpt-image-1", aPicker.account)
  await f.restart()
  assert.equal((await f.images()).current, "gpt-image-1")

  f.reply("/models", list)
  const late = f.requests.find((r) => !r.done && manifestPath(r.path))
  await f.switchTo("b")
  assert.equal(f.model(), undefined)
  await populate(f)
  late.reply(manifestLow)
  await setImmediate()
  assert.ok(f.model("gpt-test-fast"))
  const bPicker = await f.images()
  assert.equal(bPicker.current, "gpt-image-2")
  assert.equal((await f.selectImage("gpt-image-1", aPicker.account)).type, "stale")

  assert.ok(f.storage.has(slotA))
  f.accounts.delete("a")
  f.notify("a")
  await setImmediate()
  assert.equal(f.storage.has(slotA), false)
  assert.equal(f.storage.has(aPicker.account), false)
  await f.restart()
  assert.ok(f.model("gpt-test-fast"))
})
