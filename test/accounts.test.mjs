// Run with Node 24: npm run build && node --test
import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"
import { test } from "node:test"
import plugin from "../dist/index.js"

const settle = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) await setImmediate()
}
const gateway = "https://example.test/v1"
const list = {
  data: [
    { id: "gpt-test", context_window: 272_000, max_context_window: 872_000 },
    { id: "gpt-fallback", context_window: 272_000 },
    { id: "gpt-image-1" },
    { id: "gpt-image-2" },
  ],
}
const call = { error: (type, message, data) => ({ type, message, data }) }
const manifest = {
  models: [
    {
      slug: "gpt-test",
      context_window: 272_000,
      max_context_window: 872_000,
      supported_reasoning_levels: ["high", "max"],
      service_tiers: [{ id: "priority" }],
    },
    {
      slug: "gpt-fallback",
      context_window: 272_000,
      supported_reasoning_levels: ["high"],
    },
  ],
}

async function fixture(t) {
  const accounts = new Map()
  const requests = []
  const aliases = []
  const storage = new Map()
  const handlers = {}
  const modelTransforms = []
  let active, transform, send, reloads = 0
  const events = new ReadableStream({ start(controller) { send = (event) => controller.enqueue(event) } })
  t.mock.timers.enable({ apis: ["setInterval"] })
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === "https://registry.npmjs.org/@openai%2Fcodex/latest") return Response.json({ version: "0.180.1" })
    if (url.startsWith("https://models.dev/")) {
      const text = {
        input: { price: 2, overrides: [{ when: { context: { gt: 272_000 } }, price: 4 }] },
        output: { price: 3 },
      }
      return Response.json({
        models: {
          "gpt-test": { release_date: "2026-01-01", cost: { text } },
          "gpt-fallback": { release_date: "2026-01-02", cost: { text } },
          "gpt-image-2": { release_date: "2026-02-01" },
        },
      })
    }
    const { promise, resolve } = Promise.withResolvers()
    const request = {
      path: url.slice(gateway.length),
      done: false,
      reply(data, status = 200) {
        request.done = true
        resolve(Response.json(data, { status }))
      },
    }
    requests.push(request)
    return promise
  })
  const cleanup = await plugin.setup({
    options: { baseURL: gateway, refreshMs: 5000 },
    integration: {
      transform: (fn) => fn({ update() {}, method: { update() {} } }),
      get: async () => ({ data: { connections: [...accounts.values()] } }),
      connection: {
        active: async () => accounts.get(active),
        resolve: async ({ id }) => ({ type: "key", key: `key-${id}`, metadata: { accountAlias: `  账号 ${id} ` } }),
      },
    },
    rpc: {
      register: async (_, value) => {
        Object.assign(handlers, value)
        return { events: { emit: async (_, alias) => { aliases.push(alias) } } }
      },
    },
    storage: { get: (key) => storage.get(key), set: (key, value) => storage.set(key, value), remove: (key) => storage.delete(key) },
    provider: { transform: (fn) => { transform = fn }, reload() { reloads++ } },
    model: { transform: async (fn) => { modelTransforms.push(fn) } },
    event: { subscribe: () => events },
  })
  t.after(cleanup)
  const notify = (id, type = "credential.updated") => send({ type, data: { integrationID: "sub2api", credentialID: id } })
  return {
    accounts, aliases, notify, storage,
    reloads: () => reloads,
    reply(match, data, status = 200) {
      const request = requests.find(
        (item) => !item.done && (typeof match === "function" ? match(item.path) : item.path === match),
      )
      assert.ok(request, "expected a pending request")
      request.reply(data, status)
    },
    async switchTo(id) {
      active = id
      if (!accounts.has(id)) {
        accounts.set(id, { type: "credential", id, label: "Sub2API", method: "key" })
        notify(id)
      }
      notify(id, "credential.switched")
      await setImmediate()
    },
    model(id = "gpt-test") {
      let models
      transform({ add: (provider) => { models = provider.models } })
      return models.find((model) => model.id === id)
    },
    applyModelTransforms(prepare) {
      let models
      transform({
        add: (provider) => {
          models = provider.models.map((model) => ({ ...model, limit: { ...model.limit } }))
        },
      })
      prepare?.(models)
      for (const fn of modelTransforms) {
        fn({
          list: (providerID) => (providerID === "sub2api" ? models : []),
          update: (providerID, id, update) => {
            const model = providerID === "sub2api" && models.find((item) => item.id === id)
            if (model) update(model)
          },
        })
      }
      return models
    },
    images() {
      return handlers.images({}, call)
    },
    selectImage(model, account) {
      return handlers.selectImage({ account, model }, call)
    },
  }
}

test("loads gateway metadata and restores context limits after OpenAI context caps", async (t) => {
  const f = await fixture(t)
  await f.switchTo("a")
  f.reply("/models", list)
  await settle()
  assert.equal(f.model("gpt-test").limit.context, 872_000)
  assert.equal(f.model("gpt-fallback").limit.context, 272_000)

  f.reply((path) => path.startsWith("/models?"), manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  const astra = f.model("gpt-test")
  assert.equal(astra.limit.context, 872_000)
  assert.deepEqual(astra.variants.map((variant) => variant.id), ["high", "max"])
  assert.equal(astra.cost[0].input, 3)
  assert.equal(astra.cost[1].tier.size, 272_000)
  assert.equal(astra.cost[1].input, 6)
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  assert.equal(f.model("gpt-fallback").limit.context, 272_000)

  const models = f.applyModelTransforms((items) => {
    const model = items.find((item) => item.id === "gpt-test")
    model.limit = {
      ...model.limit,
      input: 272_000,
      context: Math.min(model.limit.context, 272_000 + model.limit.output),
    }
  })
  assert.deepEqual(models.find((model) => model.id === "gpt-test").limit, {
    context: 872_000,
    output: 32_000,
  })
})

test("refresh keeps the last good catalog and avoids reloads when unchanged", async (t) => {
  const f = await fixture(t)
  t.mock.method(console, "error", () => {})
  await f.switchTo("a")
  f.reply("/models", list)
  f.reply((path) => path.startsWith("/models?"), manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  const reloads = f.reloads()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)

  t.mock.timers.tick(5000)
  await setImmediate()
  f.reply("/models", list)
  f.reply((path) => path.startsWith("/models?"), manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  assert.equal(f.reloads(), reloads)
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)

  t.mock.timers.tick(5000)
  await setImmediate()
  f.reply("/models", { error: "unavailable" }, 503)
  f.reply((path) => path.startsWith("/models?"), { error: "unavailable" }, 503)
  f.reply("/sub2api/billing", { error: "unavailable" }, 503)
  await settle()
  assert.equal(f.reloads(), reloads)
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
})

test("accounts isolate aliases and image preferences", async (t) => {
  const f = await fixture(t)
  f.storage.set("imageModel", "gpt-image-1")
  await f.switchTo("a")
  f.reply("/models", list)
  await settle()
  const aPicker = await f.images()
  assert.equal(aPicker.current, "gpt-image-1")
  assert.equal(f.storage.get("imageModel/a"), "gpt-image-1")

  await f.switchTo("b")
  assert.equal(f.model(), undefined)
  assert.deepEqual(await f.images(), {
    type: "unavailable",
    message: "No Sub2API image models are available",
    data: {},
  })
  f.reply("/models", list)
  await settle()
  const bPicker = await f.images()
  assert.equal(bPicker.current, "gpt-image-2")
  assert.deepEqual(await f.selectImage("missing", bPicker.account), {
    type: "unknown",
    message: 'Unknown Sub2API image model "missing"',
    data: { model: "missing" },
  })
  assert.deepEqual(await f.selectImage("gpt-image-1", aPicker.account), {
    type: "stale",
    message: "Image model picker is outdated; open it again",
    data: {},
  })
  assert.deepEqual(await f.selectImage("gpt-image-1", bPicker.account), { model: "gpt-image-1" })
  assert.equal(f.storage.get("imageModel/a"), "gpt-image-1")
  assert.equal(f.storage.get("imageModel/b"), "gpt-image-1")
  assert.deepEqual(f.aliases.map((value) => value.label), ["账号 a", "账号 b"])

  f.accounts.delete("a")
  f.notify("a")
  await settle()
  assert.deepEqual([...f.storage.entries()], [["imageModel/b", "gpt-image-1"]])
})
