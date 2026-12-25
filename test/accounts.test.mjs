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
const manifestLow = {
  models: [
    { slug: "gpt-test", context_window: 272_000, max_context_window: 872_000, supported_reasoning_levels: ["low"] },
    { slug: "gpt-fallback", context_window: 272_000, supported_reasoning_levels: ["low"] },
  ],
}
const devData = {
  models: {
    "gpt-test": {
      release_date: "2026-01-01",
      cost: {
        text: {
          input: { price: 2, overrides: [{ when: { context: { gt: 272_000 } }, price: 4 }] },
          output: { price: 3 },
        },
      },
    },
    "gpt-fallback": { release_date: "2026-01-02" },
    "gpt-image-2": { release_date: "2026-02-01" },
  },
}
const manifestPath = (path) => path.startsWith("/models?")
const call = { error: (type, message, data) => ({ type, message, data }) }

async function fixture(t, options = {}) {
  const accounts = new Map()
  const requests = []
  const aliases = []
  const storage = new Map()
  const handlers = {}
  const modelTransforms = []
  let active, transform, send, reloads = 0, reloadPlan
  const registry = options.registry ?? (() => Response.json({ version: "0.180.1" }))
  const modelsDev = options.modelsDev ?? (() => Response.json(devData))
  t.mock.timers.enable({ apis: ["setInterval"] })
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://registry.npmjs.org/@openai%2Fcodex/latest") return registry()
    if (url.startsWith("https://models.dev/")) return modelsDev()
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
    provider: {
      transform: (fn) => { transform = fn },
      reload() {
        reloads++
        if (!reloadPlan) return Promise.resolve()
        const plan = reloadPlan
        reloadPlan = undefined
        return plan()
      },
    },
    model: { transform: async (fn) => { modelTransforms.push(fn) } },
    event: {
      subscribe: ({ signal } = {}) => new ReadableStream({
        start(controller) {
          send = (event) => controller.enqueue(event)
          signal?.addEventListener("abort", () => {
            try { controller.close() } catch {}
          }, { once: true })
        },
      }),
    },
  })
  t.after(cleanup)
  const notify = (id, type = "credential.updated") => send({ type, data: { integrationID: "sub2api", credentialID: id } })
  return {
    accounts, aliases, notify, storage, requests,
    reloads: () => reloads,
    failNextReload() { reloadPlan = () => Promise.reject(new Error("reload failed")) },
    deferNextReload() {
      let resolve
      const promise = new Promise((done) => { resolve = done })
      reloadPlan = () => promise
      return { resolve }
    },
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
    applyModelTransforms(prepare, extras = []) {
      let models
      transform({
        add: (provider) => {
          models = provider.models.map((model) => ({ ...model, limit: { ...model.limit } }))
        },
      })
      const clone = (model) => ({ ...model, limit: { ...model.limit } })
      const raw = new Map(models.map((model) => [String(model.id), clone(model)]))
      prepare?.(models, raw)
      const groups = new Map([["sub2api", models], ["other", extras]])
      const rawGroups = new Map([["sub2api", raw], ["other", new Map(extras.map((model) => [String(model.id), model]))]])
      for (const fn of modelTransforms) {
        fn({
          list: (providerID) => (providerID ? groups.get(String(providerID)) ?? [] : [...models, ...extras]),
          provider: {
            get: (providerID) => {
              const entries = rawGroups.get(String(providerID))
              return entries ? { models: entries } : undefined
            },
            list: () => [...rawGroups.entries()].map(([id, entries]) => ({ provider: { id }, models: entries })),
          },
          update: (providerID, id, update) => {
            const model = groups.get(String(providerID))?.find((item) => item.id === id)
            if (model) update(model)
          },
        })
      }
      return { models, extras }
    },
    images() {
      return handlers.images({}, call)
    },
    selectImage(model, account) {
      return handlers.selectImage({ account, model }, call)
    },
  }
}

test("loads gateway metadata and restores capped context limits", async (t) => {
  const f = await fixture(t)
  await f.switchTo("a")
  f.reply("/models", list)
  await settle()
  assert.equal(f.model("gpt-test").limit.context, 872_000)
  assert.equal(f.model("gpt-fallback").limit.context, 272_000)

  f.reply(manifestPath, manifest)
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

  const foreign = {
    id: "gpt-test",
    providerID: "other",
    limit: { context: 304_000, input: 272_000, output: 32_000 },
  }
  const { models, extras } = f.applyModelTransforms((items, raw) => {
    const rawAstra = raw.get("gpt-test")
    rawAstra.limit = { ...rawAstra.limit, context: 300_000 }
    const astra = items.find((model) => model.id === "gpt-test")
    astra.limit = { ...astra.limit, context: 300_000, input: 272_000 }

    const rawFast = raw.get("gpt-test-fast")
    rawFast.limit = { ...rawFast.limit, output: 64_000 }
    const fast = items.find((model) => model.id === "gpt-test-fast")
    fast.limit = {
      ...fast.limit,
      output: 64_000,
      input: 272_000,
      context: Math.min(fast.limit.context, 272_000 + 64_000),
    }

    const fallback = items.find((model) => model.id === "gpt-fallback")
    fallback.limit = { ...fallback.limit, context: 500_000 }
  }, [foreign])
  for (const id of ["gpt-test", "gpt-test-fast"]) {
    assert.deepEqual(models.find((model) => model.id === id).limit, {
      context: 872_000,
      output: 32_000,
    })
  }
  assert.equal(models.find((model) => model.id === "gpt-fallback").limit.context, 500_000)
  assert.deepEqual(extras[0].limit, { context: 304_000, input: 272_000, output: 32_000 })
})

test("refresh keeps the last good catalog and picks up manifest changes", async (t) => {
  const f = await fixture(t)
  t.mock.method(console, "error", () => {})
  await f.switchTo("a")
  f.reply("/models", list)
  f.reply(manifestPath, manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  const reloads = f.reloads()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)

  t.mock.timers.tick(5000)
  await setImmediate()
  f.reply("/models", list)
  f.reply(manifestPath, manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  assert.equal(f.reloads(), reloads)
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)

  t.mock.timers.tick(5000)
  await setImmediate()
  f.reply("/models", { error: "unavailable" }, 503)
  f.reply(manifestPath, { error: "unavailable" }, 503)
  f.reply("/sub2api/billing", { error: "unavailable" }, 503)
  await settle()
  assert.equal(f.reloads(), reloads)
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)

  t.mock.timers.tick(5000)
  await setImmediate()
  f.reply("/models", list)
  f.reply(manifestPath, manifestLow)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  assert.equal(f.model("gpt-test-fast"), undefined)
  assert.deepEqual(f.model("gpt-test").variants.map((variant) => variant.id), ["low"])
})

test("failed provider reload retries on the next publish", async (t) => {
  const f = await fixture(t)
  t.mock.method(console, "error", () => {})
  await f.switchTo("a")
  f.reply("/models", list)
  await settle()
  const reloads = f.reloads()
  f.failNextReload()
  f.reply(manifestPath, manifest)
  await settle()
  assert.equal(f.model("gpt-test-fast"), undefined)
  assert.equal(f.reloads(), reloads + 1)

  t.mock.timers.tick(5000)
  await setImmediate()
  f.reply("/models", list)
  f.reply(manifestPath, manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  assert.equal(f.reloads(), reloads + 2)
})

test("account switch clears models while a publish reload is pending", async (t) => {
  const f = await fixture(t)
  const pending = f.deferNextReload()
  await f.switchTo("a")
  f.reply("/models", list)
  await settle()
  assert.equal(f.model().limit.context, 872_000)
  assert.equal(f.reloads(), 1)

  await f.switchTo("b")
  await settle()
  assert.equal(f.model(), undefined)
  assert.equal(f.reloads(), 2)

  pending.resolve()
  await settle()
  assert.equal(f.model(), undefined)
  assert.equal(f.reloads(), 2)
})

test("accounts isolate aliases, image preferences and late responses", async (t) => {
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
  const aborted = f.requests.filter((request) => !request.done && request.signal?.aborted)
  assert.ok(aborted.length >= 2)
  for (const request of aborted) {
    if (request.path === "/sub2api/billing") request.reply({ effective_rate_multiplier: 5 })
    else request.reply(manifestLow)
  }
  f.reply("/models", list)
  f.reply(manifestPath, manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 2 })
  await settle()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 4)
  assert.deepEqual(f.model("gpt-test").variants.map((variant) => variant.id), ["high", "max"])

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
  assert.equal(f.storage.get("imageModel/b"), "gpt-image-1")
  assert.deepEqual(f.aliases.map((value) => value.label), ["账号 a", "账号 b"])

  f.accounts.get("a").label = "Sub2API 3"
  f.notify("a")
  await settle()
  assert.equal(f.aliases.length, 2)

  f.accounts.delete("a")
  f.notify("a")
  await settle()
  assert.deepEqual([...f.storage.entries()], [["imageModel/b", "gpt-image-1"]])
})

test("manifest waits for registry lookup while a missing billing endpoint is ignored", async (t) => {
  const registry = Promise.withResolvers()
  const f = await fixture(t, { registry: () => registry.promise })
  const errors = t.mock.method(console, "error", () => {})
  await f.switchTo("a")
  f.reply("/models", list)
  f.reply("/sub2api/billing", { error: "missing" }, 404)
  await settle()
  assert.equal(f.model().cost[0].input, 2)
  assert.equal(f.requests.some((request) => manifestPath(request.path)), false)

  registry.resolve(Response.json({ version: "0.180.1" }))
  await settle()
  f.reply(manifestPath, manifest)
  await settle()
  assert.equal(
    f.requests.some((request) => request.path === "/models?format=codex&client_version=0.180.1" && !request.signal?.aborted),
    true,
  )
  assert.equal(f.model("gpt-test-fast").cost[0].input, 2)
  assert.equal(errors.mock.callCount(), 0)
})

test("slow metadata merges across refresh ticks without blocking models", async (t) => {
  const metadata = Promise.withResolvers()
  const f = await fixture(t, { modelsDev: () => metadata.promise })
  await f.switchTo("a")
  f.reply("/models", list)
  f.reply(manifestPath, manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  assert.equal(f.model("gpt-test").limit.context, 872_000)
  assert.deepEqual(f.model("gpt-test").cost, [])

  const reloads = f.reloads()
  t.mock.timers.tick(5000)
  await setImmediate()
  f.reply("/models", list)
  f.reply(manifestPath, manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  metadata.resolve(Response.json(devData))
  await settle()
  assert.equal(f.model("gpt-test").cost[0].input, 3)
  assert.equal(f.model("gpt-test").cost[1].tier.size, 272_000)
  assert.ok(f.reloads() > reloads)
})
