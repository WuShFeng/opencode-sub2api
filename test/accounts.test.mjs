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
const account = (id) => ({ type: "credential", id, label: "Sub2API", method: "key" })
const credential = async ({ id }) => ({ type: "key", key: `key-${id}`, metadata: { accountAlias: `  账号 ${id} ` } })

async function fixture(t, options = {}) {
  const accounts = new Map()
  let active = options.active
  if (active) accounts.set(active, account(active))
  const getActive = t.mock.fn(async () => accounts.get(active))
  const requests = []
  const aliases = []
  const storage = new Map(options.storage)
  const handlers = {}
  const modelTransforms = []
  let transform, send, cleanup, reloads = 0, reloadPlan
  const registry = options.registry ?? (() => Response.json({ version: "0.180.1" }))
  const modelsDev = options.modelsDev ?? (() => Response.json(devData))
  t.mock.timers.enable({ apis: ["setInterval"] })
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://registry.npmjs.org/@openai%2Fcodex/latest") return registry()
    if (url.startsWith("https://models.dev/")) return modelsDev()
    const { promise, resolve, reject } = Promise.withResolvers()
    const { pathname, search } = new URL(url)
    const request = {
      url,
      path: pathname.slice("/v1".length) + search,
      authorization: init.headers.Authorization,
      signal: init?.signal,
      done: false,
      reply(data, status = 200) {
        request.done = true
        if (data instanceof Error) return reject(data)
        resolve(Response.json(data, { status }))
      },
    }
    requests.push(request)
    return promise
  })
  const setup = plugin.setup({
    options: { baseURL: options.baseURL ?? gateway, refreshMs: 5000 },
    integration: {
      transform: (fn) => fn({ update() {}, method: { update() {} } }),
      get: async () => ({ data: { connections: [...accounts.values()] } }),
      connection: {
        active: getActive,
        resolve: options.resolve ?? credential,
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
  }).then((dispose) => { cleanup = dispose })
  const dispose = () => {
    cleanup?.()
    cleanup = undefined
  }
  t.after(dispose)
  if (active) await setImmediate()
  else await setup
  const notify = (id, type = "credential.updated") => send({
    type,
    data: type === "integration.updated" ? {} : { integrationID: "sub2api", credentialID: id },
  })
  const provider = () => {
    let value
    transform({ add: (item) => { value = item } })
    return value
  }
  return {
    accounts, aliases, getActive, notify, storage, requests, provider, dispose,
    ready: () => !!cleanup,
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
      if (id && !accounts.has(id)) {
        accounts.set(id, account(id))
        notify(id)
      }
      notify(id, "credential.switched")
      await setImmediate()
    },
    model(id = "gpt-test") {
      return provider().models.find((model) => model.id === id)
    },
    applyModelTransforms(prepare, extras = []) {
      const clone = (model) => ({ ...model, limit: { ...model.limit } })
      const models = provider().models.map(clone)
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

async function assertEmptyCatalog(f, reloads = 0) {
  assert.equal(f.provider().models.length, 0)
  assert.equal(f.applyModelTransforms().models.length, 0)
  assert.equal((await f.images()).type, "unavailable")
  assert.equal((await f.selectImage("gpt-image-1", "imageModel/a")).type, "unavailable")
  assert.equal(f.reloads(), reloads)
}

test("list-first startup waits for the Codex version, manifest and merged reload, but not metadata", async (t) => {
  const registry = Promise.withResolvers()
  const metadata = Promise.withResolvers()
  const modelsDev = t.mock.fn(() => metadata.promise)
  const f = await fixture(t, { active: "a", registry: () => registry.promise, modelsDev })
  f.reply("/models", list)
  await settle()
  await assertEmptyCatalog(f)
  assert.equal(f.ready(), false)
  assert.equal(f.requests.length, 2)

  registry.resolve(Response.json({ version: "0.180.1" }))
  await settle()
  assert.equal(f.ready(), false)
  await assertEmptyCatalog(f)
  const pending = f.deferNextReload()
  f.reply("/models?format=codex&client_version=0.180.1", manifest)
  await settle()
  assert.equal(f.reloads(), 1)
  assert.ok(f.model("gpt-test-fast"))
  assert.equal(f.ready(), false)
  pending.resolve()
  await settle()
  assert.equal(f.ready(), true)
  assert.equal(f.reloads(), 1)
  assert.equal(modelsDev.mock.callCount(), 1)
  assert.deepEqual(f.provider().sourceConnection, account("a"))
  const fast = f.model("gpt-test-fast")
  assert.equal(fast.modelID, "gpt-test")
  assert.deepEqual(fast.settings, { serviceTier: "priority" })
  assert.deepEqual(fast.experimental.speed, { base: "gpt-test", id: "fast", faster: true })
  assert.deepEqual(fast.variants.map((variant) => variant.id), ["high", "max"])
  assert.equal(fast.limit.context, 872_000)
  assert.deepEqual(fast.cost, [])
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  metadata.resolve(Response.json(devData))
  await settle()
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
})

test("manifest-first startup publishes the list scope, Fast and early pricing together", async (t) => {
  const f = await fixture(t, { active: "a" })
  f.reply(manifestPath, manifest)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  await assertEmptyCatalog(f)
  assert.equal(f.ready(), false)
  const pending = f.deferNextReload()
  f.reply("/models", { data: [{ id: "gpt-test" }, { id: "claude-only" }, { id: "gpt-image-1" }] })
  await settle()
  assert.equal(f.ready(), false)
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  pending.resolve()
  await settle()
  assert.equal(f.ready(), true)
  assert.equal(f.reloads(), 1)
  assert.equal(f.requests.length, 3)
  assert.deepEqual(f.provider().models.map((model) => model.id), ["gpt-test", "gpt-test-fast", "claude-only", "gpt-image-1"])
  assert.equal((await f.images()).current, "gpt-image-1")
})

test("startup respects explicit fast tiers and real model IDs", async (t) => {
  const f = await fixture(t, { active: "a" })
  f.reply(manifestPath, { models: [
    manifest.models[0],
    { slug: "gpt-other", service_tiers: [{ id: "priority" }, { id: "fast" }] },
  ] })
  await settle()
  await assertEmptyCatalog(f)
  f.reply("/models", { data: [{ id: "gpt-test" }, { id: "gpt-test-fast" }, { id: "gpt-other" }] })
  await settle()
  assert.equal(f.ready(), true)
  assert.equal(f.model("gpt-test-fast").modelID, "gpt-test-fast")
  assert.equal(f.model("gpt-other-fast").settings.serviceTier, "fast")
  assert.equal(f.model("gpt-other-priority").settings.serviceTier, "priority")
})

for (const [reason, data, status] of [
  ["HTTP 503", {}, 503],
  ["empty response", { data: [], models: [] }],
  ["invalid entries", { data: [null, {}], models: [{ slug: " " }] }],
  ["timeout", new DOMException("timeout", "TimeoutError")],
]) {
  for (const source of ["list", "manifest"]) {
    test(`startup uses the other source on ${source} ${reason}`, async (t) => {
      t.mock.method(console, "error", () => {})
      const f = await fixture(t, { active: "a" })
      f.reply("/models", source === "list" ? data : list, source === "list" ? status : 200)
      await settle()
      assert.equal(f.ready(), false)
      await assertEmptyCatalog(f)
      f.reply(manifestPath, source === "manifest" ? data : manifest, source === "manifest" ? status : 200)
      await settle()
      assert.equal(f.ready(), true)
      assert.equal(f.model().limit.context, 872_000)
      assert.equal(f.model("gpt-fallback").limit.context, 272_000)
      assert.equal(!!f.model("gpt-test-fast"), source === "list")
    })
  }
}

test("after two failures recovery waits across ticks, then refresh removes delisted models immediately", async (t) => {
  t.mock.method(console, "error", () => {})
  const f = await fixture(t, { active: "a" })
  f.reply(manifestPath, {}, 503)
  f.reply("/models", {}, 503)
  await settle()
  assert.equal(f.ready(), true)
  await assertEmptyCatalog(f)
  t.mock.timers.tick(5000)
  await settle()
  f.reply("/models", list)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  f.notify("a", "integration.updated")
  await settle()
  t.mock.timers.tick(5000)
  await settle()
  assert.equal(f.requests.length, 5)
  await assertEmptyCatalog(f)
  f.reply(manifestPath, manifest)
  await settle()
  assert.equal(f.reloads(), 1)
  assert.equal(f.model("gpt-test-fast").cost[0].input, 3)
  t.mock.timers.tick(5000)
  await settle()
  f.reply("/models", { data: [{ id: "gpt-fallback" }] })
  await settle()
  assert.equal(f.model(), undefined)
  assert.equal(f.model("gpt-test-fast"), undefined)
  assert.ok(f.model("gpt-fallback"))
})

for (const [sources, listStatus, manifestStatus] of [
  ["both sources", 200, 200],
  ["only the new manifest", 503, 200],
  ["only the new list", 200, 503],
]) {
  test(`a failed first reload rolls back to empty and retries with ${sources}`, async (t) => {
    t.mock.method(console, "error", () => {})
    const f = await fixture(t, { active: "a" })
    f.reply("/models", { data: [{ id: "gpt-old" }] })
    await settle()
    f.failNextReload()
    f.reply(manifestPath, manifest)
    await settle()
    assert.equal(f.ready(), true)
    await assertEmptyCatalog(f, 1)
    t.mock.timers.tick(5000)
    await settle()
    f.reply(manifestPath, manifest, manifestStatus)
    await settle()
    await assertEmptyCatalog(f, 1)
    f.reply("/models", list, listStatus)
    await settle()
    assert.equal(f.model("gpt-old"), undefined)
    assert.ok(f.model())
    assert.equal(!!f.model("gpt-test-fast"), manifestStatus === 200)
    assert.equal(f.reloads(), 2)
  })
}

test("startup follows integration.updated even when the initial credential lookup finishes late", async (t) => {
  const first = Promise.withResolvers()
  const resolve = t.mock.fn(async () => ({ type: "key", key: "new" }))
  resolve.mock.mockImplementationOnce(() => first.promise)
  const f = await fixture(t, { active: "a", resolve })
  assert.equal(f.requests.length, 0)
  f.notify("a", "integration.updated")
  await settle()
  assert.equal(f.requests.length, 3)
  assert.ok(f.requests.every((request) => request.authorization === "Bearer new"))
  f.reply("/models", list)
  await settle()
  assert.equal(f.ready(), false)
  f.reply(manifestPath, manifest)
  await settle()
  assert.equal(f.ready(), true)
  first.resolve({ type: "key", key: "stale" })
  await settle()
  assert.equal(f.requests.length, 3)
  assert.ok(f.model("gpt-test-fast"))
})

test("same-account startup events reuse discovery and a superseded lookup cannot release setup", async (t) => {
  const first = Promise.withResolvers()
  const resolve = t.mock.fn(async () => ({ type: "key", key: "key-a" }))
  resolve.mock.mockImplementationOnce(() => first.promise)
  const f = await fixture(t, { active: "a", resolve })
  f.notify("a")
  await settle()
  f.reply("/models", list)
  first.resolve({ type: "key", key: "key-a" })
  await settle()
  assert.equal(f.ready(), false)
  f.notify("a", "credential.switched")
  await settle()
  f.notify("a", "integration.updated")
  await settle()
  assert.equal(f.ready(), false)
  await assertEmptyCatalog(f)
  assert.equal(resolve.mock.callCount(), 4)
  assert.equal(f.requests.length, 3)
  assert.ok(f.requests.every((request) => !request.signal.aborted))

  const latest = Promise.withResolvers()
  resolve.mock.mockImplementationOnce(() => latest.promise)
  f.notify("a")
  await settle()
  f.reply(manifestPath, manifest)
  await settle()
  assert.equal(f.ready(), false)
  latest.resolve({ type: "key", key: "key-a" })
  await settle()
  assert.equal(f.ready(), true)
  assert.equal(f.requests.length, 3)
  assert.ok(f.model("gpt-test-fast"))
})

test("switching cancels A before B's credential resolves and ignores stale active lookups", async (t) => {
  const stale = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const f = await fixture(t, {
    active: "a",
    resolve: (active) => active.id === "b" ? pending.promise : credential(active),
  })
  f.reply("/models", list)
  f.getActive.mock.mockImplementationOnce(() => stale.promise)
  f.notify("a", "integration.updated")
  await settle()
  await f.switchTo("b")
  f.requests.find((request) => manifestPath(request.path)).reply(manifest)
  await settle()
  await assertEmptyCatalog(f)
  assert.equal(f.provider().sourceConnection, undefined)
  assert.ok(f.requests.every((request) => request.signal.aborted))
  assert.equal(f.ready(), false)

  pending.resolve({ type: "key", key: "key-b" })
  await settle()
  f.notify("b", "integration.updated")
  await settle()
  assert.equal(f.requests.length, 6)
  f.reply("/models", list)
  f.reply(manifestPath, manifest)
  await settle()
  stale.resolve(account("a"))
  await settle()
  assert.equal(f.ready(), true)
  assert.deepEqual(f.provider().sourceConnection, account("b"))
  assert.ok(f.model("gpt-test-fast"))
  assert.equal((await f.images()).account, "imageModel/b")
})

test("startup waits for B even if clearing A fails while its publish is pending", async (t) => {
  let expected
  await t.test("clean startup on B", async (t) => {
    const f = await fixture(t, { active: "b" })
    f.reply("/models", list)
    f.reply(manifestPath, manifest)
    await settle()
    assert.equal(f.ready(), true)
    expected = f.provider()
  })
  const f = await fixture(t, { active: "a", storage: [["imageModel/a", "gpt-image-1"]] })
  const pending = f.deferNextReload()
  f.reply("/models", { data: [{ id: "gpt-a" }] })
  f.reply(manifestPath, manifestLow)
  await settle()
  assert.ok(f.model("gpt-a"))
  const old = [...f.requests]
  t.mock.method(console, "error", () => {})
  f.accounts.set("b", account("b"))
  f.failNextReload()
  await f.switchTo("b")
  assert.ok(old.every((request) => request.signal.aborted))
  assert.equal(f.ready(), false)
  await assertEmptyCatalog(f, 2)
  assert.deepEqual(f.provider().sourceConnection, account("b"))
  assert.equal(f.requests.length, 6)
  f.reply("/models", list)
  await settle()
  assert.equal(f.ready(), false)
  await assertEmptyCatalog(f, 2)
  const publishB = f.deferNextReload()
  f.reply(manifestPath, manifest)
  await settle()
  assert.equal(f.ready(), false)
  publishB.resolve()
  await settle()
  assert.equal(f.ready(), true)
  assert.deepEqual(f.provider(), expected)
  const reloads = f.reloads()
  pending.resolve()
  for (const request of old) {
    if (!request.done) request.reply(manifestPath(request.path) ? manifestLow : { effective_rate_multiplier: 7 })
  }
  await settle()
  assert.equal(f.reloads(), reloads)
  assert.deepEqual(f.provider(), expected)
})

test("startup replaces discovery on key and URL changes and ends on disconnect", async (t) => {
  let credential = { type: "key", key: "old" }
  const f = await fixture(t, { active: "a", resolve: async () => credential })
  f.reply("/models", list)
  await settle()
  credential = { type: "key", key: "new" }
  f.notify("a")
  await settle()
  assert.ok(f.requests.slice(0, 3).every((request) => request.signal.aborted))
  assert.equal(f.requests[3].authorization, "Bearer new")
  assert.equal(f.model(), undefined)
  credential.metadata = { baseURL: "https://new.test" }
  f.notify("a", "integration.updated")
  await settle()
  assert.equal(f.requests.length, 9)
  assert.ok(f.requests.slice(3, 6).every((request) => request.signal.aborted))
  assert.equal(f.requests[6].url, "https://new.test/v1/models")
  assert.equal(f.provider().info.settings.baseURL, "https://new.test/v1")
  f.requests.find((request) => manifestPath(request.path)).reply(manifestLow)
  f.reply(manifestPath, manifest)
  await settle()
  await assertEmptyCatalog(f)
  assert.equal(f.ready(), false)
  await f.switchTo(undefined)
  assert.equal(f.ready(), true)
  assert.ok(f.requests.every((request) => request.signal.aborted))
  assert.deepEqual(f.provider().models, [])
  assert.equal(f.provider().sourceConnection, undefined)
})

for (const missing of ["credential", "base URL"]) {
  test(`startup needs no gateway requests with a missing ${missing}`, async (t) => {
    t.mock.property(process, "env", {})
    t.mock.method(console, "error", () => {})
    const options = missing === "credential" ? { resolve: async () => undefined } : { baseURL: "" }
    const f = await fixture(t, { active: "a", ...options })
    assert.equal(f.ready(), true)
    assert.equal(f.requests.length, 0)
    assert.equal(f.provider().sourceConnection, undefined)
  })
}

test("startup without an account completes immediately and cleanup stops background work", async (t) => {
  const f = await fixture(t)
  assert.equal(f.ready(), true)
  assert.equal(f.requests.length, 0)
  await f.switchTo("a")
  f.dispose()
  assert.ok(f.requests.every((request) => request.signal.aborted))
  for (const request of f.requests) request.reply(manifestPath(request.path) ? manifest : list)
  t.mock.timers.tick(5000)
  await settle()
  assert.equal(f.reloads(), 0)
  assert.equal(f.requests.length, 3)
  assert.equal(f.model(), undefined)
})

test("loads gateway metadata and restores capped context limits", async (t) => {
  const f = await fixture(t)
  await f.switchTo("a")
  f.reply("/models", list)
  await settle()
  await assertEmptyCatalog(f)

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
  f.reply(manifestPath, manifestLow)
  await settle()
  assert.equal(f.model("gpt-test-fast"), undefined)
  assert.deepEqual(f.model("gpt-test").variants.map((variant) => variant.id), ["low"])
})

test("failed provider reload retries on the next publish", async (t) => {
  const f = await fixture(t)
  t.mock.method(console, "error", () => {})
  await f.switchTo("a")
  f.reply("/models", list)
  f.reply(manifestPath, manifestLow)
  f.reply("/sub2api/billing", { effective_rate_multiplier: 1.5 })
  await settle()
  const reloads = f.reloads()
  t.mock.timers.tick(5000)
  await setImmediate()
  f.reply("/models", list)
  await settle()
  f.failNextReload()
  f.reply(manifestPath, manifest)
  await settle()
  assert.equal(f.model("gpt-test-fast"), undefined)
  assert.deepEqual(f.model().variants.map((variant) => variant.id), ["low"])
  assert.equal(f.reloads(), reloads + 1)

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
  f.reply(manifestPath, manifest)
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
  f.reply(manifestPath, manifestLow)
  await settle()
  const aPicker = await f.images()
  assert.equal(aPicker.current, "gpt-image-1")
  assert.equal(f.storage.get("imageModel/a"), "gpt-image-1")

  t.mock.timers.tick(5000)
  await settle()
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
    else if (request.path === "/models") request.reply({ data: [{ id: "gpt-stale" }] })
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
  t.mock.timers.tick(5000)
  await settle()
  await assertEmptyCatalog(f)
  assert.equal(f.requests.length, 2)

  registry.resolve(Response.json({ version: "0.180.1" }))
  await settle()
  const pending = f.deferNextReload()
  f.reply(manifestPath, manifest)
  await settle()
  t.mock.timers.tick(5000)
  await settle()
  assert.equal(f.requests.length, 3)
  pending.resolve()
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
