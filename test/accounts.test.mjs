// Run with Node 24: npm run build && node --test
import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"
import { test } from "node:test"
import plugin from "../dist/index.js"

const settle = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) await setImmediate()
}
const gateway = "https://example.test/v1"
const list = { data: [{ id: "gpt-test" }, { id: "gpt-image-1" }, { id: "gpt-image-2" }] }
const manifest = {
  models: [{ slug: "gpt-test", supported_reasoning_levels: ["high", "max"], service_tiers: [{ id: "priority" }] }],
}

async function fixture(t, registry = () => Response.json({ version: "0.180.1" })) {
  const accounts = new Map()
  const requests = []
  const aliases = []
  const storage = new Map()
  const handlers = {}
  let active, transform, command, form, send, reloads = 0
  const events = new ReadableStream({ start(controller) { send = (event) => controller.enqueue(event) } })
  t.mock.timers.enable({ apis: ["setInterval"] })
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://registry.npmjs.org/@openai%2Fcodex/latest") return registry()
    if (url.startsWith("https://models.dev/")) {
      const text = { input: { price: 2 }, output: { price: 3 } }
      return Response.json({
        models: {
          "gpt-test": { release_date: "2026-01-01", cost: { text } },
          "gpt-image-2": { release_date: "2026-02-01" },
        },
      })
    }
    const { promise, resolve } = Promise.withResolvers()
    // Intentionally allow responses after abort to exercise stale-result protection.
    requests.push({
      path: url.slice(gateway.length),
      signal: options.signal,
      reply: (data, status = 200) => resolve(Response.json(data, { status })),
    })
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
    command: { transform: (fn) => fn({ add: (value) => { command = value } }) },
    session: { form: { create: (value) => { form = value }, get: async () => form } },
    event: { subscribe: () => events },
  })
  t.after(cleanup)
  const notify = (id, type = "credential.updated") => send({ type, data: { integrationID: "sub2api", credentialID: id } })
  return {
    accounts, aliases, notify, requests, storage,
    reloads: () => reloads,
    manifests: () => requests.filter((r) => r.path.startsWith("/models?")),
    billing: () => requests.filter((r) => r.path === "/sub2api/billing"),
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
    imageModels() {
      const call = {
        error: (type, message, data) => ({ type, message, data }),
      }
      return handlers.images({}, call)
    },
    selectImage(model, account) {
      const call = {
        error: (type, message, data) => ({ type, message, data }),
      }
      return handlers.selectImage({ account, model }, call)
    },
    async imageCommand(text = "") {
      await command.execute({ sessionID: "s", prompt: { text } })
      return form
    },
    async replyImageForm(model) {
      send({ type: "form.replied", data: { sessionID: "s", id: "form", answer: { model } } })
      await setImmediate()
    },
  }
}

test("registry lookup only delays the manifest and ignores a missing billing endpoint", async (t) => {
  const registry = Promise.withResolvers()
  const f = await fixture(t, () => registry.promise)
  const errors = t.mock.method(console, "error", () => {})
  await f.switchTo("a")
  f.requests[0].reply(list)
  f.billing()[0].reply({}, 404)
  await setImmediate()
  assert.equal(f.model().cost[0].input, 2)
  assert.equal(f.manifests().length, 0)
  await f.switchTo("b")
  registry.resolve(Response.json({ version: "0.180.1" }))
  await setImmediate()
  assert.deepEqual(f.manifests().map((r) => r.path), ["/models?format=codex&client_version=0.180.1"])
  assert.equal(f.manifests()[0].signal.aborted, false)
  assert.equal(errors.mock.callCount(), 0)
})

test("slow metadata augments the list independently, including across refresh ticks", async (t) => {
  const f = await fixture(t)
  await f.switchTo("a")
  f.requests[0].reply(list)
  await setImmediate()
  assert.equal(f.model().variants.length, 4)
  assert.equal(f.model().cost[0].input, 2)
  t.mock.timers.tick(5000)
  await setImmediate()
  assert.deepEqual(f.requests.slice(3).map((r) => r.path), ["/models"])
  f.requests[3].reply(list)
  f.manifests()[0].reply(manifest)
  await setImmediate()
  assert.deepEqual(f.model("gpt-test-fast").variants.map((v) => v.id), ["high", "max"])
  f.billing()[0].reply({ effective_rate_multiplier: 1.5 })
  await setImmediate()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  t.mock.timers.tick(5000)
  await setImmediate()
  f.requests[4].reply(list)
  await setImmediate()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  f.manifests()[1].reply({ models: [{ slug: "gpt-test", supported_reasoning_levels: ["low"] }] })
  await setImmediate()
  assert.equal(f.model("gpt-test-fast"), undefined)
  assert.equal(f.requests.length, 7)
})

test("unchanged periodic refresh keeps models and speed variants without reloading", async (t) => {
  const f = await fixture(t)
  await f.switchTo("a")
  f.requests[0].reply(list)
  f.manifests()[0].reply(manifest)
  f.billing()[0].reply({ effective_rate_multiplier: 1.5 })
  await settle()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  const reloads = f.reloads()
  const before = f.requests.length

  t.mock.timers.tick(5000)
  await setImmediate()
  const round = f.requests.slice(before)
  assert.deepEqual(round.map((r) => r.path).sort(), [
    "/models",
    "/models?format=codex&client_version=0.180.1",
    "/sub2api/billing",
  ])
  round.find((r) => r.path === "/models").reply(list)
  await setImmediate()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  assert.equal(f.reloads(), reloads)
  round.find((r) => r.path.startsWith("/models?")).reply(manifest)
  await setImmediate()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  assert.equal(f.reloads(), reloads)
  round.find((r) => r.path === "/sub2api/billing").reply({ effective_rate_multiplier: 1.5 })
  await settle()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  assert.equal(f.reloads(), reloads)
})

test("failed background refresh keeps the last good model catalog", async (t) => {
  const f = await fixture(t)
  t.mock.method(console, "error", () => {})
  await f.switchTo("a")
  f.requests[0].reply(list)
  f.manifests()[0].reply(manifest)
  f.billing()[0].reply({ effective_rate_multiplier: 1.5 })
  await settle()
  const reloads = f.reloads()
  const before = f.requests.length

  t.mock.timers.tick(5000)
  await setImmediate()
  const round = f.requests.slice(before)
  round.find((r) => r.path === "/models").reply({ error: "unavailable" }, 503)
  round.find((r) => r.path.startsWith("/models?")).reply({ error: "unavailable" }, 503)
  round.find((r) => r.path === "/sub2api/billing").reply({ error: "unavailable" }, 503)
  await settle()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  assert.equal(f.reloads(), reloads)
})

test("accounts on one gateway isolate aliases, late responses and image selections", async (t) => {
  const f = await fixture(t)
  f.storage.set("imageModel", "gpt-image-1")
  await f.switchTo("a")
  f.requests[0].reply(list)
  await setImmediate()
  const aPicker = await f.imageModels()
  assert.equal(aPicker.current, "gpt-image-1")
  f.accounts.get("a").label = "Sub2API 3"
  f.notify("a")
  await setImmediate()
  assert.equal(f.requests.length, 3)
  await f.switchTo("b")
  assert.equal(f.model(), undefined)
  assert.deepEqual(await f.imageModels(), { type: "unavailable", message: "No Sub2API image models are available", data: {} })
  assert.ok(f.requests[1].signal.aborted && f.requests[2].signal.aborted)
  f.manifests()[1].reply({ models: [{ slug: "gpt-test", supported_reasoning_levels: ["low"] }] })
  f.billing()[1].reply({ effective_rate_multiplier: 2 })
  f.requests[3].reply(list)
  await setImmediate()
  f.manifests()[0].reply(manifest)
  f.billing()[0].reply({ effective_rate_multiplier: 5 })
  assert.equal(f.model("gpt-test-fast"), undefined)
  assert.equal(f.model().cost[0].input, 4)
  assert.deepEqual(await f.selectImage("gpt-image-1", aPicker.account), {
    type: "stale",
    message: "Image model picker is outdated; open it again",
    data: {},
  })
  assert.equal(f.storage.get("imageModel/b"), undefined)
  const bPicker = await f.imageModels()
  assert.equal(bPicker.current, "gpt-image-2")
  assert.deepEqual(await f.selectImage("missing", bPicker.account), { type: "unknown", message: 'Unknown Sub2API image model "missing"', data: { model: "missing" } })
  assert.equal((await f.imageModels()).current, "gpt-image-2")
  assert.deepEqual(await f.selectImage("gpt-image-1", bPicker.account), { model: "gpt-image-1" })
  assert.equal((await f.imageModels()).current, "gpt-image-1")
  assert.equal(f.storage.get("imageModel/a"), "gpt-image-1")
  assert.equal(f.storage.get("imageModel/b"), "gpt-image-1")
  assert.deepEqual(f.aliases.map((value) => value.label), ["账号 a", "账号 b"])
  f.accounts.delete("a")
  f.notify("a")
  await setImmediate()
  assert.deepEqual([...f.storage.entries()], [["imageModel/b", "gpt-image-1"]])
  assert.equal(f.requests.length, 6)
})

test("server /image command remains available to native clients and stores form replies", async (t) => {
  const f = await fixture(t)
  await f.switchTo("a")
  f.requests[0].reply(list)
  await setImmediate()
  const form = await f.imageCommand()
  assert.equal(form.title, "Select Sub2API image model")
  assert.deepEqual(form.metadata, { plugin: "sub2api.provider", kind: "image-model", account: "imageModel/a" })
  assert.deepEqual(form.fields[0].options.map((option) => option.value), ["gpt-image-2", "gpt-image-1"])
  assert.equal(form.fields[0].default, "gpt-image-2")
  await f.replyImageForm("gpt-image-1")
  assert.equal(f.storage.get("imageModel/a"), "gpt-image-1")
  assert.equal((await f.imageModels()).current, "gpt-image-1")
  await assert.rejects(() => f.imageCommand("gpt-image-1"), /Use \/image without arguments/)
})

for (const { name, fields, expected } of [
  {
    name: "prefers max_context_window over context_window",
    fields: { context_window: 500_000, max_context_window: 872_000 },
    expected: 872_000,
  },
  {
    name: "falls back to context_window when max_context_window is absent",
    fields: { context_window: 272_000 },
    expected: 272_000,
  },
]) {
  test(name, async (t) => {
    const f = await fixture(t)
    await f.switchTo("a")
    f.requests[0].reply({ data: [{ id: "gpt-test", ...fields }] })
    await setImmediate()
    assert.equal(f.model("gpt-test").limit.context, expected)
    f.manifests()[0].reply({
      models: [{ slug: "gpt-test", supported_reasoning_levels: ["high"], ...fields }],
    })
    await setImmediate()
    assert.equal(f.model("gpt-test").limit.context, expected)
  })
}
