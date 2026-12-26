import { Integration, Model, Plugin, Provider } from "@opencode/plugin"
import { accountUpdates, imagePreferenceKey } from "./accounts.js"
import { createCatalogCache, type RestoredCatalog } from "./catalog.js"
import { createCodexVersion } from "./codex.js"
import { sub2apiRpc } from "./rpc.js"

const PLUGIN_ID = "sub2api.provider"
const PROVIDER_ID = "sub2api"
const PROVIDER_NAME = "Sub2API"
const DEFAULT_REFRESH_MS = 600_000
const MIN_REFRESH_MS = 5_000
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_EFFORTS = ["low", "medium", "high", "xhigh"]
const ENV_NAMES = ["SUB2API_API_KEY"]
const BASE_URL_ENV = "SUB2API_BASE_URL"
const PACKAGES = {
  chat: "@opencode/ai/providers/openai-compatible",
  responses: "@opencode/ai/providers/openai-compatible/responses",
  anthropic: "@opencode/ai/providers/anthropic-compatible",
  google: "@opencode/ai/providers/google",
}
const IMAGE_PACKAGE = "@opencode/ai/providers/openai-compatible/images"
const DEFAULT_IMAGE_MODELS = ["gpt-image-2"]
const MODELS_DEV_PROVIDERS_URL = "https://models.dev/experimental/v2.0/providers"
const MODELS_DEV_CACHE_MS = 600_000
const IMAGE_MODEL_STORAGE_KEY = "imageModel"

type Protocol = keyof typeof PACKAGES

type Sub2APIOptions = {
  baseURL?: string
  refreshMs?: number
  efforts?: string[] | false
  imageModels?: string[] | false
}

type RemoteModel = Record<string, unknown>

type ServiceTier = {
  id: string
  name?: string
}

type ModelCatalog = Record<string, unknown>

type PriceParts = {
  input: number
  output: number
  read: number
  write: number
}

type ModelCost = Model.Info["cost"][number]

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : ""
}

function parseBaseURL(input: unknown): string | undefined {
  const raw = trimmed(input).replace(/\/+$/, "")
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    if (url.pathname === "/" || url.pathname === "") return `${raw}/v1`
  } catch {
    return undefined
  }
  return raw
}

function indexModels(result: unknown, field: "data" | "models") {
  const models = new Map<string, RemoteModel>()
  const items = recordValue(result)?.[field]
  if (!Array.isArray(items)) return models
  for (const raw of items) {
    const item = recordValue(raw)
    if (!item) continue
    const id = (field === "models" && trimmed(item.slug)) || trimmed(item.id)
    if (id && !models.has(id)) models.set(id, item)
  }
  return models
}

function isRemoteImageModel(id: string, item: RemoteModel) {
  return /^(?:gpt-image-|chatgpt-image|dall-e-)/i.test(id) || /^(?:images?|image_generation)$/i.test(trimmed(item.type))
}

function detectProtocol(id: string, ownedBy?: unknown, inManifest = false): Protocol {
  const name = id.toLowerCase()
  if (name.includes("claude") || name.includes("anthropic")) return "anthropic"
  if (name.includes("gemini") || name.includes("gemma")) return "google"
  const owner = trimmed(ownedBy).toLowerCase()
  if (owner.includes("anthropic")) return "anthropic"
  if (owner.includes("google")) return "google"
  if (owner.includes("openai") || inManifest) return "responses"
  if (/^(?:gpt-|chatgpt-|codex|grok-|o\d)/.test(name)) return "responses"
  return "chat"
}

function googleBaseURL(baseURL: string) {
  try {
    const url = new URL(baseURL)
    const path = url.pathname.replace(/\/+$/, "")
    if (path.endsWith("/v1")) {
      url.pathname = `${path.slice(0, -3)}/v1beta`
    } else if (!path.endsWith("/v1beta")) {
      url.pathname = `${path}/v1beta`
    }
    return url.toString().replace(/\/+$/, "")
  } catch {
    return baseURL
  }
}

function normalizeRefreshMs(input: unknown) {
  const value = Number(input)
  if (!Number.isFinite(value)) return DEFAULT_REFRESH_MS
  return Math.max(MIN_REFRESH_MS, Math.floor(value))
}

function uniqueStrings(values: readonly unknown[]) {
  return [...new Set(values.map(trimmed).filter(Boolean))]
}

function normalizeListOverride(input: unknown): string[] | undefined {
  if (input === false) return []
  if (!Array.isArray(input)) return undefined
  return uniqueStrings(input)
}

function manifestEfforts(raw: unknown) {
  if (!Array.isArray(raw)) return undefined
  const levels = uniqueStrings(raw.map((level) => recordValue(level)?.effort ?? level))
  return levels.length > 0 ? levels : undefined
}

function manifestServiceTiers(values: unknown): ServiceTier[] {
  if (!Array.isArray(values)) return []
  const tiers: ServiceTier[] = []
  for (const raw of values) {
    const record = recordValue(raw)
    const id = trimmed(record?.id)
    if (!id || tiers.some((tier) => tier.id === id)) continue
    tiers.push({ id, name: trimmed(record?.name) || undefined })
  }
  return tiers
}

function serviceTierSpeedID(tierID: string, tiers: readonly ServiceTier[]) {
  return tierID === "priority" && !tiers.some((tier) => tier.id === "fast") ? "fast" : tierID
}

function serviceTierLabel(tier: ServiceTier, speedID: string) {
  return tier.name ?? `${speedID.charAt(0).toUpperCase()}${speedID.slice(1)}`
}

function firstPositive(...values: unknown[]) {
  for (const value of values) {
    const number = Math.floor(Number(value))
    if (Number.isFinite(number) && number > 0) return number
  }
}

function effortVariants(efforts: readonly string[], protocol: Protocol): Model.Info["variants"] {
  return efforts.map((effort) => {
    const id = Model.VariantID.make(effort)
    if (protocol === "anthropic") {
      return {
        id,
        settings:
          effort === "none"
            ? { thinking: { type: "disabled" } }
            : { thinking: { type: "adaptive", display: "summarized" }, effort },
      }
    }
    if (protocol === "google") {
      return {
        id,
        settings:
          effort === "none"
            ? { thinkingConfig: { includeThoughts: false, thinkingBudget: 0 } }
            : { thinkingConfig: { includeThoughts: true, thinkingLevel: effort } },
      }
    }
    if (protocol === "responses") {
      return {
        id,
        settings: {
          reasoningEffort: effort,
          reasoningSummary: "auto",
          include: ["reasoning.encrypted_content"],
        },
      }
    }
    return { id, settings: { reasoningEffort: effort } }
  })
}

function modelLabel(item?: RemoteModel) {
  return trimmed(item?.display_name) || trimmed(item?.name)
}

function catalogModel(id: string, item: RemoteModel, manifest: boolean) {
  const date = (value: unknown) => {
    const ms = firstTimestamp(value)
    return ms ? new Date(ms).toISOString() : undefined
  }
  return {
    name: modelLabel(item) || undefined,
    owned_by: item.owned_by == null ? undefined : trimmed(item.owned_by),
    type: isRemoteImageModel(id, item) ? "image" : undefined,
    release_date: date(item.release_date),
    created: date(item.created),
    created_at: date(item.created_at),
    context_window: firstPositive(item.context_window),
    max_context_window: firstPositive(item.max_context_window),
    supported_reasoning_levels: manifest ? manifestEfforts(item.supported_reasoning_levels) : undefined,
    input_modalities: manifest && Array.isArray(item.input_modalities) ? uniqueStrings(item.input_modalities) : undefined,
    service_tiers: manifest ? manifestServiceTiers(item.service_tiers) : undefined,
  }
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function priceNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined
  return value
}

function firstTimestamp(...values: unknown[]) {
  for (const value of values) {
    if (typeof value !== "number" && typeof value !== "string") continue
    let timestamp = Number(value)
    if (Number.isNaN(timestamp)) timestamp = Date.parse(String(value))
    else if (timestamp < 1e12) timestamp *= 1000
    const millis = new Date(timestamp).getTime()
    if (millis > 0) return millis
  }
  return 0
}

const versionOrder = new Intl.Collator("en", { numeric: true })

function imageVersion(id: string) {
  const name = id.toLowerCase().replace(/(?:19|20)\d{2}[-_.]?\d{2}[-_.]?\d{2}/g, "")
  const match = /^(.+?)[-_/@:]+v?(\d+(?:\.\d+)*)(?:[-_/@:]|$)/.exec(name)
  return match ? { family: match[1], version: match[2] } : { family: name, version: "" }
}

function compareImageModels(left: Model.Info, right: Model.Info) {
  const byDate = right.time.released - left.time.released
  if (byDate) return byDate
  const a = imageVersion(left.id)
  const b = imageVersion(right.id)
  return (
    a.family.localeCompare(b.family, "en") ||
    versionOrder.compare(b.version, a.version) ||
    left.id.localeCompare(right.id, "en")
  )
}

function withPreferredImageModel(images: Model.Info[], preferredID?: string) {
  if (!preferredID || images[0]?.id === preferredID) return images
  return images.map((model) =>
    model.id === preferredID ? { ...model, time: { ...model.time, released: images[0].time.released + 1 } } : model,
  )
}

function cacheWritePrice(value: unknown): number | undefined {
  const prices = recordValue(value)
  if (!prices) return priceNumber(value)
  const valid = Object.values(prices).map(priceNumber).filter((price) => price !== undefined)
  return valid.length ? Math.min(...valid) : undefined
}

function modelDevProviderIDs(id: string, ownedBy?: unknown) {
  const result = [trimmed(ownedBy).toLowerCase().replace(/[^a-z0-9._-]+/g, "-")]
  const name = id.toLowerCase()
  if (/^(?:gpt-|chatgpt-|codex|o\d|dall-e-)/.test(name)) result.push("openai")
  else if (name.includes("claude") || name.includes("anthropic")) result.push("anthropic")
  else if (name.includes("gemini") || name.includes("gemma")) result.push("google")
  return uniqueStrings(result)
}

// Cache is scoped to one plugin setup and shared across its accounts.
function createModelDevProviderLoader() {
  const cache = new Map<string, { timestamp: number; models: ModelCatalog }>()
  return async (providerID: string, signal: AbortSignal): Promise<ModelCatalog> => {
    const now = Date.now()
    const cached = cache.get(providerID)
    if (cached && now - cached.timestamp < MODELS_DEV_CACHE_MS) return cached.models
    try {
      const response = await fetch(`${MODELS_DEV_PROVIDERS_URL}/${encodeURIComponent(providerID)}.json`, {
        headers: { Accept: "application/json", "User-Agent": "opencode-sub2api" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
      if (!response.ok) {
        await response.body?.cancel()
        return cached?.models ?? {}
      }
      const models = recordValue(recordValue(await response.json())?.models) ?? {}
      if (!signal.aborted) cache.set(providerID, { timestamp: Date.now(), models })
      return models
    } catch {
      return cached?.models ?? {}
    }
  }
}

function isGptModel(model: Model.Info) {
  return (
    /^gpt(?:-|$)/.test(String(model.family ?? "")) ||
    /(^|[/.])gpt-/.test(String(model.id)) ||
    /(^|[/.])gpt-/.test(String(model.modelID ?? ""))
  )
}

function contextPriceTierCap(cost: Model.Info["cost"]) {
  const base = cost.find((entry) => !entry.tier)
  if (!base) return
  let cap = Infinity
  for (const entry of cost) {
    if (!entry.tier || entry.tier.size <= 0) continue
    if (
      entry.input <= base.input &&
      entry.output <= base.output &&
      entry.cache.read <= base.cache.read &&
      entry.cache.write <= base.cache.write
    ) continue
    cap = Math.min(cap, entry.tier.size)
  }
  return Number.isFinite(cap) ? cap : undefined
}

function serviceTierFactor(cost: unknown, serviceTier: string | undefined) {
  if (!serviceTier) return 1
  const rules = recordValue(cost)?.multipliers
  if (!Array.isArray(rules)) return 1
  const today = new Date().toISOString().slice(0, 10)
  let factor = 1
  for (const rawRule of rules) {
    const rule = recordValue(rawRule)
    const when = recordValue(rule?.when)
    if (!rule || !when) continue
    if (Object.keys(when).some((key) => key !== "service_tier" && key !== "date")) continue
    if (recordValue(when.service_tier)?.equals !== serviceTier) continue
    const date = recordValue(when.date)
    if (typeof date?.lt === "string" && today >= date.lt) continue
    if (typeof date?.gte === "string" && today < date.gte) continue
    factor *= priceNumber(recordValue(rule.factor)?.text) ?? 1
  }
  return factor
}

function modelDevCosts(rawCost: unknown, rateMultiplier: number, serviceTier?: string): Model.Info["cost"] {
  const cost = recordValue(rawCost)
  const text = recordValue(cost?.text)
  const input = recordValue(text?.input)
  const output = recordValue(text?.output)
  if (!input || !output) return []
  const inputPrice = priceNumber(input.price)
  const outputPrice = priceNumber(output.price)
  if (inputPrice === undefined || outputPrice === undefined) return []
  const cache = recordValue(input.cache)
  const base: PriceParts = {
    input: inputPrice,
    output: outputPrice,
    read: priceNumber(cache?.read) ?? 0,
    write: cacheWritePrice(cache?.write) ?? 0,
  }
  const tiers = new Map<number, PriceParts>()
  for (const side of ["input", "output"] as const) {
    const overrides = side === "input" ? input.overrides : output.overrides
    if (!Array.isArray(overrides)) continue
    for (const raw of overrides) {
      const override = recordValue(raw)
      if (!override) continue
      const context = recordValue(recordValue(override.when)?.context)
      const size = priceNumber(context?.gt)
      if (size === undefined) continue
      const tier = tiers.get(size) ?? { ...base }
      tier[side] = priceNumber(override.price) ?? tier[side]
      if (side === "input") {
        const cache = recordValue(override.cache)
        tier.read = priceNumber(cache?.read) ?? tier.read
        tier.write = cacheWritePrice(cache?.write) ?? tier.write
      }
      tiers.set(size, tier)
    }
  }
  const multiplier = rateMultiplier * serviceTierFactor(cost, serviceTier)
  const toCost = (prices: PriceParts, size?: number): ModelCost => {
    return {
      input: prices.input * multiplier,
      output: prices.output * multiplier,
      cache: {
        read: prices.read * multiplier,
        write: prices.write * multiplier,
      },
      ...(size !== undefined ? { tier: { type: "context", size: Math.trunc(size) } } : {}),
    } as ModelCost
  }
  const sorted = [...tiers].sort(([a], [b]) => a - b)
  return [toCost(base), ...sorted.map(([size, prices]) => toCost(prices, size))]
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Sub2APIOptions
    const refreshMs = normalizeRefreshMs(options.refreshMs)
    const effortOverride = normalizeListOverride(options.efforts)
    const imageOverride = normalizeListOverride(options.imageModels)
    const fallbackBaseURL = parseBaseURL(options.baseURL) ?? parseBaseURL(process.env[BASE_URL_ENV])

    const providerID = Provider.ID.make(PROVIDER_ID)
    const integrationID = Integration.ID.make(PROVIDER_ID)
    const loadModelDevProvider = createModelDevProviderLoader()
    const codexVersion = createCodexVersion()
    const catalogs = createCatalogCache(ctx.storage, catalogModel)

    await ctx.integration.transform((editor) => {
      const alias = { type: "string", key: "accountAlias", title: "Account alias (optional)", required: false } as const
      const url = {
        type: "string",
        key: "baseURL",
        title: "Base URL",
        placeholder: "https://your-gateway.example/v1",
        pattern: "^https?://\\S+$",
        required: true,
      } as const
      editor.update(integrationID, (integration) => {
        integration.name = PROVIDER_NAME
      })
      editor.method.update({
        integrationID,
        method: {
          type: "key",
          label: "Sub2API API Key",
          form: fallbackBaseURL ? [alias] : [alias, url],
        },
      })
      editor.method.update({
        integrationID,
        method: { type: "env", names: ENV_NAMES },
      })
    })

    let preferredImageModel: string | undefined
    type ActiveConnection = Awaited<ReturnType<typeof ctx.integration.connection.active>>
    let connection: ActiveConnection
    let providerURL = fallbackBaseURL
    let chat: Model.Info[] = []
    let images: Model.Info[] = []
    let lastSignature = ""
    let disposed = false

    await ctx.provider.transform((editor) => {
      editor.add({
        info: {
          ...Provider.Info.empty(providerID),
          name: PROVIDER_NAME,
          integrationID,
          package: PACKAGES.responses,
          settings: providerURL ? { baseURL: providerURL } : {},
        },
        models: [...chat, ...withPreferredImageModel(images, preferredImageModel)],
        sourceConnection: connection,
      })
    })

    // OpenCode's built-in openai-context-caps plugin mistakes context pricing tiers
    // for hard input limits on gpt-* models. Restore only models it capped.
    await ctx.model.transform((editor) => {
      const expectedModels = new Map(chat.map((model) => [String(model.id), model]))
      const rawModels = editor.provider.get(providerID)?.models
      for (const model of editor.list(providerID)) {
        const expected = expectedModels.get(String(model.id))
        const raw = rawModels?.get(String(model.id))
        const cap = raw && isGptModel(raw) ? contextPriceTierCap(raw.cost) : undefined
        if (
          !expected ||
          !raw ||
          cap === undefined ||
          model.limit.input !== cap ||
          model.limit.output !== raw.limit.output ||
          model.limit.context !== Math.min(raw.limit.context || Infinity, cap + raw.limit.output)
        ) continue
        editor.update(providerID, model.id, (target) => {
          target.limit = { ...expected.limit }
        })
      }
    })

    const buildModels = (
      baseURL: string,
      listed: Map<string, RemoteModel>,
      manifest: Map<string, RemoteModel>,
      rateMultiplier: number | undefined,
      catalog: (id: string) => ModelCatalog | undefined,
      releases: RestoredCatalog["released"],
      restoredCosts?: RestoredCatalog["costs"],
    ) => {
      const detectedImages = new Set<string>()
      for (const entries of [listed, manifest]) {
        for (const [id, item] of entries) {
          if (isRemoteImageModel(id, item)) detectedImages.add(id)
        }
      }
      const available = [...detectedImages].filter((id) => !listed.size || listed.has(id))
      const imageIDs = new Set(imageOverride ?? (available.length ? available : DEFAULT_IMAGE_MODELS))
      const source = listed.size ? listed : manifest
      const chatModels = [...source.keys()].filter((id) => !detectedImages.has(id) && !imageIDs.has(id))

      const owner = (id: string) => listed.get(id)?.owned_by ?? manifest.get(id)?.owned_by
      const label = (id: string) => modelLabel(listed.get(id)) || modelLabel(manifest.get(id)) || id
      const metadata = (id: string) => modelDevProviderIDs(id, owner(id)).map((key) => recordValue(catalog(key)?.[id]))

      const buildImage = (id: string): Model.Info => {
        const item = listed.get(id)
        const info = manifest.get(id)
        // Preserve models.dev precedence while a fresh metadata lookup is in flight.
        const publicDate = firstTimestamp(...metadata(id).map((model) => model?.release_date))
        if (publicDate) releases.set(id, publicDate)
        const released = releases.get(id) || firstTimestamp(
          item?.release_date,
          info?.release_date,
          item?.created,
          info?.created,
          item?.created_at,
          info?.created_at,
        )

        const base = Model.Info.default(providerID, Model.ID.make(id))
        return {
          ...base,
          type: "image",
          package: IMAGE_PACKAGE,
          name: label(id),
          time: { ...base.time, released },
          limit: { ...base.limit, context: 0, output: 0 },
          capabilities: {
            ...base.capabilities,
            tools: false,
            input: ["text", "image/jpeg", "image/png", "image/webp"],
            output: ["image/png", "image/jpeg", "image/webp"],
            temperature: false,
          },
        }
      }
      const models: Model.Info[] = []
      const reserved = new Set([...listed.keys(), ...manifest.keys(), ...imageIDs])
      const previous = new Map(chat.map((model) => [String(model.id), model]))
      for (const id of chatModels) {
        const entries = metadata(id)
        const costs = (modelID: string, tier?: string) => {
          const current = previous.get(modelID)?.cost ?? restoredCosts?.get(modelID)
          if (rateMultiplier === undefined && current?.length) return current
          for (const entry of entries) {
            const prices = modelDevCosts(entry?.cost, rateMultiplier ?? 1, tier)
            if (prices.length) return prices
          }
          return current ?? []
        }
        const item = listed.get(id)
        const info = manifest.get(id)
        const protocol = detectProtocol(id, owner(id), !!info)
        const effortSource = effortOverride ?? manifestEfforts(info?.supported_reasoning_levels) ?? DEFAULT_EFFORTS
        const base = Model.Info.default(providerID, Model.ID.make(id))
        const inputs = Array.isArray(info?.input_modalities) ? uniqueStrings(info.input_modalities) : []
        const context = firstPositive(
          info?.max_context_window,
          item?.max_context_window,
          info?.context_window,
          item?.context_window,
        )
        const model: Model.Info = {
          ...base,
          package: PACKAGES[protocol],
          settings: protocol === "google" ? { baseURL: googleBaseURL(baseURL) } : undefined,
          name: label(id),
          variants: effortVariants(effortSource, protocol),
          cost: costs(id),
          limit: context ? { ...base.limit, context } : base.limit,
          capabilities: inputs.length > 0 ? { ...base.capabilities, input: inputs, output: ["text"] } : base.capabilities,
        }
        models.push(model)
        if (protocol !== "responses" && protocol !== "chat") continue
        const tiers = manifestServiceTiers(info?.service_tiers)
        for (const tier of tiers) {
          const speedID = serviceTierSpeedID(tier.id, tiers)
          const tierID = `${id}-${speedID}`
          if (reserved.has(tierID)) continue
          reserved.add(tierID)
          models.push({
            ...model,
            id: Model.ID.make(tierID),
            name: `${model.name} ${serviceTierLabel(tier, speedID)}`,
            settings: { ...model.settings, serviceTier: tier.id },
            cost: costs(tierID, tier.id),
            experimental: {
              ...model.experimental,
              speed: { base: model.modelID, id: speedID, faster: true },
            },
          })
        }
      }
      return { chat: models, images: [...imageIDs].map(buildImage).sort(compareImageModels) }
    }

    const preferenceKey = (active: NonNullable<ActiveConnection>) =>
      imagePreferenceKey(active.type === "credential" ? active.id : `env/${active.name}`)

    let preferenceQueue: Promise<void> = Promise.resolve()
    const loadPreference = (key: string, isCurrent: () => boolean) => {
      const load = async () => {
        try {
          const saved = trimmed(await ctx.storage.get(key))
          if (saved || !isCurrent()) return saved || undefined
          // Migrate the old shared preference only to the first active account.
          const legacy = trimmed(await ctx.storage.get(IMAGE_MODEL_STORAGE_KEY))
          if (!legacy || !isCurrent()) return
          await ctx.storage.set(key, legacy)
          try {
            await ctx.storage.remove(IMAGE_MODEL_STORAGE_KEY)
          } catch (error) {
            console.error(`[${PLUGIN_ID}] failed to remove legacy image model preference:`, error)
          }
          return legacy
        } catch (error) {
          console.error(`[${PLUGIN_ID}] failed to load image model preference:`, error)
        }
      }
      const result = preferenceQueue.then(load, load)
      preferenceQueue = result.then(() => undefined, () => undefined)
      return result
    }

    const setPreferredImageModel = async (key: string, id: string) => {
      try {
        await ctx.storage.set(key, id)
      } catch (error) {
        console.error(`[${PLUGIN_ID}] failed to save image model preference:`, error)
      }
      if (
        disposed ||
        !connection ||
        preferenceKey(connection) !== key ||
        !images.some((model) => model.id === id)
      ) return
      preferredImageModel = id
      try {
        await ctx.provider.reload()
      } catch (error) {
        console.error(`[${PLUGIN_ID}] failed to reload image model preference:`, error)
      }
    }

    const rpc = await ctx.rpc.register(sub2apiRpc, {
      images: async (_input, call) => {
        if (!connection || !images.length) {
          return call.error("unavailable", "No Sub2API image models are available", {})
        }
        const current = images.find((model) => model.id === preferredImageModel) ?? images[0]
        return {
          account: preferenceKey(connection),
          current: current.id,
          models: images.map((model) => ({ id: model.id, name: model.name })),
        }
      },
      selectImage: async (input, call) => {
        if (!connection || !images.length) {
          return call.error("unavailable", "No Sub2API image models are available", {})
        }
        const value = input as { account?: unknown; model?: unknown }
        const key = preferenceKey(connection)
        if (trimmed(value.account) !== key) {
          return call.error("stale", "Image model picker is outdated; open it again", {})
        }
        const model = trimmed(value.model)
        if (!model || !images.some((item) => item.id === model)) {
          return call.error("unknown", `Unknown Sub2API image model "${model}"`, { model })
        }
        await setPreferredImageModel(key, model)
        return { model }
      },
    })
    const updateAccount = await accountUpdates(ctx, integrationID, (alias) => rpc.events.emit("alias", alias), catalogs.remove)

    const resolveCredential = async (active: NonNullable<ActiveConnection>) => {
      const credential = await ctx.integration.connection.resolve(active).catch((error) => {
        console.error(`[${PLUGIN_ID}] failed to resolve credential:`, error)
      })
      if (credential?.type === "key") {
        const baseURL = parseBaseURL(credential.metadata?.baseURL) ?? fallbackBaseURL
        return { apiKey: credential.key, baseURL }
      }
      const apiKey = credential?.type === "oauth" ? credential.access : undefined
      return { apiKey, baseURL: fallbackBaseURL }
    }

    // Slow requests can span refresh ticks, but never account switches.
    const discovery = (active: NonNullable<ActiveConnection>, apiKey: string, baseURL: string) => {
      const cache = catalogs.open(active, apiKey, baseURL, effortOverride, imageOverride)
      const controller = new AbortController()
      const { signal } = controller
      const pending = new Set<string>()
      const requestedCatalogs = new Set<string>()
      const timeoutSignal = () => AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      const get = async (path: string, requestSignal = signal) => {
        const res = await fetch(`${baseURL}${path}`, {
          headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
          signal: requestSignal,
        })
        if (path === "/sub2api/billing" && res.status === 404) {
          await res.body?.cancel()
          return { effective_rate_multiplier: 1 }
        }
        if (!res.ok) {
          const detail = await res.text().catch(() => "")
          throw new Error(`GET ${path} failed: HTTP ${res.status}${detail ? ` ${detail.slice(0, 200)}` : ""}`)
        }
        return (await res.json()) as unknown
      }
      // Keep the last known inventory across refresh ticks so a partial response
      // never temporarily removes models, speed variants, prices or metadata.
      const state = {
        listed: undefined as Map<string, RemoteModel> | undefined,
        manifest: new Map<string, RemoteModel>(),
        rate: undefined as number | undefined,
        catalogs: new Map<string, ModelCatalog>(),
        releases: new Map<string, number>(),
      }
      let publishQueue: Promise<void> = Promise.resolve()
      let publishScheduled = false
      let firstRound: "restoring" | "loading" | "publishing" | undefined = "restoring"
      let hasRemote = false

      const publish = async (restored?: RestoredCatalog) => {
        if (signal.aborted || firstRound === "loading" || (!restored && !hasRemote)) return
        const listed = state.listed ?? new Map<string, RemoteModel>()
        if (!listed.size && !state.manifest.size) return
        const releases = restored?.released ?? state.releases
        const models = buildModels(
          baseURL, listed, state.manifest, state.rate, restored ? () => undefined : catalog, releases, restored?.costs,
        )
        if (signal.aborted) return
        // Freeze this publication before reload yields. Rebuilding also checks the
        // exact whitelist, normalized sources and derived IDs of a stored record.
        const snapshot = cache.snapshot(listed, state.manifest, models, releases)
        if (restored && snapshot?.data !== restored.data) return
        const signature = JSON.stringify(models)
        if (signature === lastSignature) {
          if (!restored) cache.save(snapshot)
          return
        }
        const previousChat = chat
        const previousImages = images
        const previousSignature = lastSignature
        chat = models.chat
        images = models.images
        try {
          await ctx.provider.reload()
          if (signal.aborted) return
          lastSignature = signature
        } catch (error) {
          if (signal.aborted) return
          chat = previousChat
          images = previousImages
          lastSignature = previousSignature
          throw error
        }
        if (restored) state.releases = releases
        else cache.save(snapshot)
      }

      const schedulePublish = () => {
        if (publishScheduled) return publishQueue
        publishScheduled = true
        publishQueue = publishQueue
          .then(async () => {
            publishScheduled = false
            await publish()
          })
          .catch((error) => {
            if (!signal.aborted) console.error(`[${PLUGIN_ID}] failed to publish models:`, error)
          })
        return publishQueue
      }

      const request = async <T>(key: string, fetchData: () => Promise<T>, apply: (value: T) => boolean | void) => {
        if (pending.has(key) || signal.aborted) return
        pending.add(key)
        try {
          const value = await fetchData()
          if (signal.aborted) return
          if (apply(value) === false) return
          if (firstRound !== "loading") await schedulePublish()
        } catch (error) {
          if (!signal.aborted) console.error(`[${PLUGIN_ID}] ${key} unavailable:`, error)
        } finally {
          pending.delete(key)
        }
      }

      const catalog = (id: string) => {
        const key = `models.dev/${id}`
        const loaded = state.catalogs.get(id)
        if (!requestedCatalogs.has(id) && !pending.has(key)) {
          requestedCatalogs.add(id)
          void request(key, () => loadModelDevProvider(id, signal), (models) => {
            if (Object.keys(models).length > 0 || !state.catalogs.has(id)) state.catalogs.set(id, models)
          })
        }
        return loaded
      }

      const loadList = async () => {
        try {
          return indexModels(await get("/models", timeoutSignal()), "data")
        } catch (error) {
          if (!signal.aborted) console.error(`[${PLUGIN_ID}] model list unavailable:`, error)
          return undefined
        }
      }

      const loadManifest = async () => {
        const version = await codexVersion()
        signal.throwIfAborted()
        const models = indexModels(await get(`/models?format=codex&client_version=${version}`, timeoutSignal()), "models")
        if (!models.size) throw new Error("empty Codex manifest")
        return models
      }

      const storeModels = (source: "listed" | "manifest") => (models?: Map<string, RemoteModel>) => {
        // Ignored responses must not retry a previously rolled-back publication.
        if (!models?.size) return false
        // Start metadata lookups from the first response without exposing a partial catalog.
        if (!hasRemote) {
          for (const [id, model] of models) {
            for (const key of modelDevProviderIDs(id, model.owned_by)) catalog(key)
          }
        }
        hasRemote = true
        state[source] = models
      }

      const start = async (initial = false) => {
        if (firstRound || pending.has("/models")) return
        if (initial || !lastSignature) firstRound = "loading"
        if (!lastSignature) {
          // Only carry inventory across refreshes after a successful publish.
          hasRemote = false
          state.listed = undefined
          state.manifest.clear()
        }
        requestedCatalogs.clear()
        const list = request("/models", loadList, storeModels("listed"))
        const manifest = request("/models?format=codex", loadManifest, storeModels("manifest"))
        void request("/sub2api/billing", () => get("/sub2api/billing", timeoutSignal()), (value) => {
          state.rate = priceNumber(recordValue(value)?.effective_rate_multiplier)
        })
        // Even after a cache hit, keep ticks out of the first network pair and its reload.
        // Later refreshes can publish either source as soon as it arrives.
        if (!firstRound) return
        await Promise.all([list, manifest])
        if (signal.aborted) return
        firstRound = "publishing"
        await schedulePublish()
        firstRound = undefined
      }
      const initialize = async () => {
        const restored = await cache.read(signal)
        if (signal.aborted) return
        if (restored) {
          state.listed = restored.listed
          state.manifest = restored.manifest
          try {
            await publish(restored)
          } catch {
            // A failed restore rolls back to empty; wait for a normal cold start.
          }
        }
        if (signal.aborted) return
        firstRound = undefined
        const refresh = start(true)
        if (!lastSignature) await refresh
      }
      return { apiKey, ready: initialize(), start, cancel: () => controller.abort() }
    }

    let current: ReturnType<typeof discovery> | undefined
    let revision = 0
    let startup: PromiseWithResolvers<number> | undefined = Promise.withResolvers()
    let warnedMissingBaseURL = false

    const clearDiscovery = async () => {
      current?.cancel()
      current = undefined
      const hadModels = !!lastSignature || chat.length > 0 || images.length > 0
      chat = []
      images = []
      preferredImageModel = undefined
      connection = undefined
      providerURL = fallbackBaseURL
      lastSignature = ""
      if (!hadModels) return
      try {
        await ctx.provider.reload()
      } catch (error) {
        if (!disposed) console.error(`[${PLUGIN_ID}] failed to clear models:`, error)
      }
    }

    const refresh = async (periodic = false): Promise<void> => {
      if (disposed) return
      const check = ++revision
      const isCurrent = () => !disposed && check === revision
      try {
        const active = await ctx.integration.connection.active(integrationID)
        if (!isCurrent()) return
        // Revoke the old account before waiting for the new credential.
        if (connection && (active?.type !== connection.type || preferenceKey(active) !== preferenceKey(connection))) {
          await clearDiscovery()
          if (!isCurrent()) return
        }
        if (!active) return
        const { apiKey, baseURL } = await resolveCredential(active)
        if (!isCurrent()) return
        if (current && baseURL === providerURL && apiKey === current.apiKey) {
          connection = active
          if (periodic) void current.start()
          return
        }

        if (current) {
          await clearDiscovery()
          if (!isCurrent()) return
        }
        if (!apiKey || !baseURL) {
          if (apiKey && !baseURL && !warnedMissingBaseURL) {
            warnedMissingBaseURL = true
            console.error(
              `[${PLUGIN_ID}] missing base URL: connect again through /connect or set ${BASE_URL_ENV}`,
            )
          }
          return
        }
        warnedMissingBaseURL = false
        const preferred = await loadPreference(preferenceKey(active), isCurrent)
        if (!isCurrent()) return
        preferredImageModel = preferred
        connection = active
        providerURL = baseURL
        current = discovery(active, apiKey, baseURL)
      } catch (error) {
        if (!disposed) console.error(`[${PLUGIN_ID}] failed to refresh models:`, error)
      } finally {
        // A newer event can take over even if an old lookup or reload never settles.
        if (startup && isCurrent()) {
          await current?.ready
          if (isCurrent()) startup.resolve(check)
        }
      }
    }

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["credential.updated", "credential.switched", "integration.updated"],
          signal: controller.signal,
        })) {
          if (event.type !== "integration.updated" && event.data.integrationID !== integrationID) continue
          if (event.type === "credential.updated") {
            void updateAccount(event.data.credentialID).catch((error) => {
              console.error(`[${PLUGIN_ID}] account update:`, error)
            })
          }
          void refresh()
        }
      } catch (error) {
        if (!controller.signal.aborted) console.error(`[${PLUGIN_ID}] event subscription failed:`, error)
      }
    })()

    void refresh()
    // An event may also arrive between resolving readiness and resuming setup.
    while (await startup.promise !== revision) startup = Promise.withResolvers()
    startup = undefined
    const timer = setInterval(() => void refresh(true), refreshMs)
    return () => {
      disposed = true
      current?.cancel()
      controller.abort()
      clearInterval(timer)
      return catalogs.close()
    }
  },
})
