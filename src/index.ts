import { Integration, Model, Plugin, Provider } from "@opencode/plugin"

const PLUGIN_ID = "sub2api.provider"
const PROVIDER_ID = "sub2api"
const INTEGRATION_ID = "sub2api"
const PROVIDER_NAME = "Sub2API"
const DEFAULT_REFRESH_MS = 600_000
const MIN_REFRESH_MS = 5_000
const DEFAULT_EFFORTS = ["low", "medium", "high", "xhigh"]
const ENV_NAMES = ["SUB2API_API_KEY"]
const BASE_URL_ENV = "SUB2API_BASE_URL"
const OPENAI_PACKAGE = "@opencode/ai/providers/openai-compatible"
const OPENAI_RESPONSES_PACKAGE = "@opencode/ai/providers/openai-compatible/responses"
const IMAGE_PACKAGE = "@opencode/ai/providers/openai-compatible/images"
const ANTHROPIC_PACKAGE = "@opencode/ai/providers/anthropic-compatible"
const GOOGLE_PACKAGE = "@opencode/ai/providers/google"
const DEFAULT_IMAGE_MODELS = ["gpt-image-2"]
const MODELS_DEV_PROVIDERS_URL = "https://models.dev/experimental/v2.0/providers"
const MODELS_DEV_CACHE_MS = 600_000
const IMAGE_MODEL_STORAGE_KEY = "imageModel"

type Protocol = "responses" | "chat" | "anthropic" | "google"

type Sub2APIOptions = {
  baseURL?: string
  refreshMs?: number
  efforts?: string[] | false
  imageModels?: string[] | false
}

type RemoteModel = {
  id?: unknown
  type?: unknown
  display_name?: unknown
  name?: unknown
  owned_by?: unknown
  created?: unknown
  created_at?: unknown
  release_date?: unknown
  context_window?: unknown
  max_context_window?: unknown
}

type RemoteManifestModel = RemoteModel & {
  slug?: unknown
  supported_reasoning_levels?: unknown
  service_tiers?: unknown
  input_modalities?: unknown
}

type ServiceTier = {
  id: string
  name?: string
}

type ModelDevProvider = {
  models: Record<string, unknown>
}

type CachedModelDevProvider = {
  timestamp: number
  data: ModelDevProvider | undefined
}

type PriceParts = {
  input: number
  output: number
  read: number
  write: number
}

type ModelCost = Model.Info["cost"][number]

const modelDevProviders = new Map<string, CachedModelDevProvider>()

function parseBaseURL(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined
  const raw = input.trim().replace(/\/+$/, "")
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

function isRemoteImageModel(id: string, item: RemoteModel) {
  if (/^(?:gpt-image-|chatgpt-image|dall-e-)/i.test(id)) return true
  return typeof item.type === "string" && /^(?:images?|image_generation)$/i.test(item.type)
}

function detectProtocol(id: string, ownedBy?: unknown, inManifest = false): Protocol {
  const name = id.toLowerCase()
  if (name.includes("claude") || name.includes("anthropic")) return "anthropic"
  if (name.includes("gemini") || name.includes("gemma")) return "google"
  const owner = typeof ownedBy === "string" ? ownedBy.toLowerCase() : ""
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

function uniqueStrings(values: readonly unknown[]): string[] {
  const result: string[] = []
  for (const item of values) {
    if (typeof item !== "string") continue
    const value = item.trim()
    if (!value || result.includes(value)) continue
    result.push(value)
  }
  return result
}

function normalizeListOverride(input: unknown): string[] | undefined {
  if (input === false) return []
  if (!Array.isArray(input)) return undefined
  return uniqueStrings(input)
}

function manifestEfforts(item: RemoteManifestModel | undefined): string[] | undefined {
  if (!item || !Array.isArray(item.supported_reasoning_levels)) return undefined
  const levels = uniqueStrings(
    item.supported_reasoning_levels.map((level) => {
      if (typeof level === "string") return level
      if (level && typeof level === "object" && typeof (level as { effort?: unknown }).effort === "string") {
        return (level as { effort: string }).effort
      }
      return undefined
    }),
  )
  return levels.length > 0 ? levels : undefined
}

function manifestServiceTiers(item: RemoteManifestModel | undefined): ServiceTier[] {
  if (!item || !Array.isArray(item.service_tiers)) return []
  const tiers: ServiceTier[] = []
  for (const raw of item.service_tiers) {
    if (!raw || typeof raw !== "object") continue
    const record = raw as { id?: unknown; name?: unknown }
    const id = typeof record.id === "string" ? record.id.trim() : ""
    if (!id || tiers.some((tier) => tier.id === id)) continue
    const name = typeof record.name === "string" ? record.name.trim() : ""
    tiers.push(name ? { id, name } : { id })
  }
  return tiers
}

function serviceTierSpeedID(tierID: string, tiers: readonly ServiceTier[]) {
  return tierID === "priority" && !tiers.some((tier) => tier.id === "fast") ? "fast" : tierID
}

function serviceTierLabel(tier: ServiceTier, speedID: string) {
  return tier.name ?? `${speedID.charAt(0).toUpperCase()}${speedID.slice(1)}`
}

function positiveInt(value: unknown) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : undefined
}

function firstPositive(...values: unknown[]) {
  for (const value of values) {
    const number = positiveInt(value)
    if (number !== undefined) return number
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

function modelLabel(item: RemoteModel | undefined, fallback: string) {
  if (typeof item?.display_name === "string" && item.display_name.trim()) return item.display_name.trim()
  if (typeof item?.name === "string" && item.name.trim()) return item.name.trim()
  return fallback
}

function errorMessage(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason)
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

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return undefined
  const timestamp = Number(value)
  if (Number.isNaN(timestamp) && typeof value === "string") return positiveInt(Date.parse(value))
  return positiveInt(timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp)
}

function firstTimestamp(...values: unknown[]) {
  for (const value of values) {
    const timestamp = parseTimestamp(value)
    if (timestamp !== undefined) return timestamp
  }
  return 0
}

const versionOrder = new Intl.Collator("en", { numeric: true })

function imageVersion(id: string) {
  // Ignore snapshot dates when comparing versions within a model family.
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

function withPreferredImageModel(models: readonly Model.Info[], preferredID: string | undefined) {
  if (!preferredID) return models
  const images = models.filter((model) => model.type === "image")
  if (!images.some((model) => String(model.id) === preferredID)) return models
  const released = Math.max(0, ...images.map((model) => model.time.released)) + 1
  return models.map((model) =>
    model.type === "image" && String(model.id) === preferredID
      ? { ...model, time: { ...model.time, released } }
      : model,
  )
}

function cacheWritePrice(value: unknown): number | undefined {
  const direct = priceNumber(value)
  if (direct !== undefined) return direct
  const prices = recordValue(value)
  if (!prices) return undefined
  let result: number | undefined
  for (const item of Object.values(prices)) {
    const price = priceNumber(item)
    if (price !== undefined && (result === undefined || price < result)) result = price
  }
  return result
}

function modelDevProviderIDs(id: string, ownedBy?: unknown) {
  const result: string[] = []
  if (typeof ownedBy === "string") {
    const normalized = ownedBy
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
    if (normalized) result.push(normalized)
  }
  const name = id.toLowerCase()
  if (/^(?:gpt-|chatgpt-|codex|o\d|dall-e-)/.test(name)) result.push("openai")
  else if (name.includes("claude") || name.includes("anthropic")) result.push("anthropic")
  else if (name.includes("gemini") || name.includes("gemma")) result.push("google")
  return uniqueStrings(result)
}

async function loadModelDevProvider(providerID: string): Promise<ModelDevProvider | undefined> {
  const now = Date.now()
  const cached = modelDevProviders.get(providerID)
  if (cached && now - cached.timestamp < MODELS_DEV_CACHE_MS) return cached.data
  try {
    const response = await fetch(`${MODELS_DEV_PROVIDERS_URL}/${encodeURIComponent(providerID)}.json`, {
      headers: { Accept: "application/json", "User-Agent": "opencode-sub2api" },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      modelDevProviders.set(providerID, { timestamp: now, data: undefined })
      return undefined
    }
    const body = recordValue(await response.json())
    const models = recordValue(body?.models)
    const data = models ? { models } : undefined
    modelDevProviders.set(providerID, { timestamp: now, data })
    return data
  } catch {
    modelDevProviders.set(providerID, { timestamp: now, data: undefined })
    return undefined
  }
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
    const tier = recordValue(when.service_tier)
    if (!tier || tier.equals !== serviceTier) continue
    const date = recordValue(when.date)
    if (date) {
      if (typeof date.lt === "string" && !(today < date.lt)) continue
      if (typeof date.gte === "string" && !(today >= date.gte)) continue
    }
    const ruleFactor = priceNumber(recordValue(rule.factor)?.text)
    if (ruleFactor !== undefined) factor *= ruleFactor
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
  const tiers = new Map<number, Partial<PriceParts>>()
  const mergeTier = (size: number, patch: Partial<PriceParts>) => {
    const current = tiers.get(size) ?? {}
    tiers.set(size, {
      ...current,
      ...(patch.input !== undefined ? { input: patch.input } : {}),
      ...(patch.output !== undefined ? { output: patch.output } : {}),
      ...(patch.read !== undefined ? { read: patch.read } : {}),
      ...(patch.write !== undefined ? { write: patch.write } : {}),
    })
  }
  const addInputOverrides = (rawOverrides: unknown) => {
    if (!Array.isArray(rawOverrides)) return
    for (const rawOverride of rawOverrides) {
      const override = recordValue(rawOverride)
      if (!override) continue
      const context = recordValue(recordValue(override.when)?.context)
      const size = priceNumber(context?.gt)
      if (size === undefined) continue
      const overrideCache = recordValue(override.cache)
      mergeTier(size, {
        input: priceNumber(override.price),
        read: priceNumber(overrideCache?.read),
        write: cacheWritePrice(overrideCache?.write),
      })
    }
  }
  const addOutputOverrides = (rawOverrides: unknown) => {
    if (!Array.isArray(rawOverrides)) return
    for (const rawOverride of rawOverrides) {
      const override = recordValue(rawOverride)
      if (!override) continue
      const context = recordValue(recordValue(override.when)?.context)
      const size = priceNumber(context?.gt)
      if (size === undefined) continue
      mergeTier(size, { output: priceNumber(override.price) })
    }
  }
  addInputOverrides(input.overrides)
  addOutputOverrides(output.overrides)
  const multiplier = rateMultiplier * serviceTierFactor(cost, serviceTier)
  const toCost = (prices: PriceParts, size?: number): ModelCost => {
    const value = {
      input: prices.input * multiplier,
      output: prices.output * multiplier,
      cache: {
        read: prices.read * multiplier,
        write: prices.write * multiplier,
      },
      ...(size !== undefined ? { tier: { type: "context", size: Math.trunc(size) } } : {}),
    }
    return value as unknown as ModelCost
  }
  const result: ModelCost[] = [toCost(base)]
  for (const size of [...tiers.keys()].sort((left, right) => left - right)) {
    const tier = tiers.get(size)
    if (!tier) continue
    result.push(
      toCost(
        {
          input: tier.input ?? base.input,
          output: tier.output ?? base.output,
          read: tier.read ?? base.read,
          write: tier.write ?? base.write,
        },
        size,
      ),
    )
  }
  return result
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Sub2APIOptions
    const refreshMs = normalizeRefreshMs(options.refreshMs)
    const effortOverride = normalizeListOverride(options.efforts)
    const imageOverride = normalizeListOverride(options.imageModels)
    const presetBaseURL = parseBaseURL(options.baseURL)
    const envBaseURL = parseBaseURL(process.env[BASE_URL_ENV])
    const fallbackBaseURL = presetBaseURL ?? envBaseURL

    const providerID = Provider.ID.make(PROVIDER_ID)
    const integrationID = Integration.ID.make(INTEGRATION_ID)

    await ctx.integration.transform((editor) => {
      editor.update(integrationID, (integration) => {
        integration.name = PROVIDER_NAME
      })
      editor.method.update({
        integrationID,
        method: {
          type: "key",
          label: "Sub2API API Key",
          form: fallbackBaseURL
            ? undefined
            : [
                {
                  type: "string",
                  key: "baseURL",
                  title: "Base URL",
                  description: "Sub2API gateway URL, including /v1 (for example https://your-gateway.example/v1)",
                  placeholder: "https://your-gateway.example/v1",
                  pattern: "^https?://\\S+$",
                  required: true,
                },
              ],
        },
      })
      editor.method.update({
        integrationID,
        method: { type: "env", names: ENV_NAMES },
      })
    })

    let preferredImageModel: string | undefined
    try {
      const stored = await ctx.storage.get(IMAGE_MODEL_STORAGE_KEY)
      if (typeof stored === "string" && stored.trim()) preferredImageModel = stored.trim()
    } catch (error) {
      console.error(`[${PLUGIN_ID}] failed to load image model preference:`, error)
    }

    type ActiveConnection = Awaited<ReturnType<typeof ctx.integration.connection.active>>
    const source: { models: Model.Info[]; connection: ActiveConnection; baseURL: string | undefined } = {
      models: [],
      connection: undefined,
      baseURL: fallbackBaseURL,
    }
    let lastSignature = ""
    let disposed = false

    await ctx.provider.transform((editor) => {
      editor.add({
        info: {
          ...Provider.Info.empty(providerID),
          name: PROVIDER_NAME,
          integrationID,
          package: OPENAI_RESPONSES_PACKAGE,
          settings: source.baseURL ? { baseURL: source.baseURL } : {},
        },
        models: withPreferredImageModel(source.models, preferredImageModel),
        sourceConnection: source.connection,
      })
    })

    const loadModels = async (apiKey: string, baseURL: string): Promise<Model.Info[]> => {
      const headers = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" }
      const fetchJson = async (path: string) => {
        const res = await fetch(`${baseURL}${path}`, { headers, signal: AbortSignal.timeout(15_000) })
        if (!res.ok) {
          const detail = await res.text().catch(() => "")
          throw new Error(`GET ${path} failed: HTTP ${res.status}${detail ? ` ${detail.slice(0, 200)}` : ""}`)
        }
        return (await res.json()) as unknown
      }

      const [listResult, manifestResult, billingResult] = await Promise.allSettled([
        fetchJson("/models"),
        fetchJson("/models?format=codex"),
        fetchJson("/sub2api/billing"),
      ])

      let listed: RemoteModel[] = []
      if (listResult.status === "fulfilled") {
        const body = listResult.value as { data?: unknown }
        if (Array.isArray(body?.data)) listed = body.data as RemoteModel[]
      }

      const manifest = new Map<string, RemoteManifestModel>()
      if (manifestResult.status === "fulfilled") {
        const body = manifestResult.value as { models?: unknown }
        if (Array.isArray(body?.models)) {
          for (const raw of body.models) {
            if (!raw || typeof raw !== "object") continue
            const item = raw as RemoteManifestModel
            const id = typeof item.slug === "string" ? item.slug.trim() : typeof item.id === "string" ? item.id.trim() : ""
            if (id) manifest.set(id, item)
          }
        }
      }

      if (listResult.status === "rejected" && manifest.size === 0) {
        const detail = manifestResult.status === "rejected" ? errorMessage(manifestResult.reason) : "empty Codex manifest"
        throw new Error(`model discovery failed: ${errorMessage(listResult.reason)}; ${detail}`)
      }
      if (listResult.status === "fulfilled" && manifestResult.status === "rejected") {
        console.error(`[${PLUGIN_ID}] codex manifest unavailable, using default reasoning efforts:`, manifestResult.reason)
      }
      const billing = billingResult.status === "fulfilled" ? recordValue(billingResult.value) : undefined
      const billingMultiplier = priceNumber(billing?.effective_rate_multiplier)
      const rateMultiplier = billingMultiplier && billingMultiplier > 0 ? billingMultiplier : 1

      const pricingProviderIDs = new Set<string>()
      for (const item of listed) {
        if (!item || typeof item.id !== "string" || !item.id.trim()) continue
        for (const providerID of modelDevProviderIDs(item.id.trim(), item.owned_by)) pricingProviderIDs.add(providerID)
      }
      for (const [id, item] of manifest) {
        for (const providerID of modelDevProviderIDs(id, item.owned_by)) pricingProviderIDs.add(providerID)
      }
      const pricingCatalogs = new Map(
        await Promise.all(
          [...pricingProviderIDs].map(
            async (providerID) => [providerID, await loadModelDevProvider(providerID)] as const,
          ),
        ),
      )
      const modelCosts = (id: string, ownedBy?: unknown, serviceTier?: string): Model.Info["cost"] => {
        for (const providerID of modelDevProviderIDs(id, ownedBy)) {
          const provider = pricingCatalogs.get(providerID)
          const model = provider ? recordValue(provider.models[id]) : undefined
          const cost = model ? recordValue(model.cost) : undefined
          if (!cost) continue
          const costs = modelDevCosts(cost, rateMultiplier, serviceTier)
          if (costs.length > 0) return costs
        }
        return []
      }
      const modelDevReleaseTime = (id: string, ownedBy?: unknown): number | undefined => {
        for (const providerID of modelDevProviderIDs(id, ownedBy)) {
          const provider = pricingCatalogs.get(providerID)
          const model = provider ? recordValue(provider.models[id]) : undefined
          const released = parseTimestamp(model?.release_date)
          if (released !== undefined) return released
        }
        return undefined
      }
      const imageReleaseTime = (id: string, item?: RemoteModel, info?: RemoteManifestModel) =>
        firstTimestamp(
          modelDevReleaseTime(id, item?.owned_by ?? info?.owned_by),
          item?.release_date,
          info?.release_date,
          item?.created,
          info?.created,
          item?.created_at,
          info?.created_at,
        )

      const seen = new Set<string>()
      const buildImage = (id: string, label: string, released: number): Model.Info => {
        const base = Model.Info.default(providerID, Model.ID.make(id))
        return {
          ...base,
          type: "image",
          package: IMAGE_PACKAGE,
          name: label,
          variants: [],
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
      const build = (id: string, label: string, item?: RemoteModel): Model.Info => {
        const info = manifest.get(id)
        const protocol = detectProtocol(id, item?.owned_by, info !== undefined)
        const effortSource = effortOverride ?? manifestEfforts(info) ?? DEFAULT_EFFORTS
        const base = Model.Info.default(providerID, Model.ID.make(id))
        const inputs = Array.isArray(info?.input_modalities)
          ? uniqueStrings(info.input_modalities as readonly unknown[])
          : []
        const context = firstPositive(
          info?.context_window,
          item?.context_window,
          info?.max_context_window,
          item?.max_context_window,
        )
        const protocolSettings =
          protocol === "anthropic"
            ? { package: ANTHROPIC_PACKAGE }
            : protocol === "google"
              ? { package: GOOGLE_PACKAGE, settings: { baseURL: googleBaseURL(baseURL) } }
              : protocol === "responses"
                ? { package: OPENAI_RESPONSES_PACKAGE }
                : { package: OPENAI_PACKAGE }
        return {
          ...base,
          ...protocolSettings,
          name: label,
          variants: effortVariants(effortSource, protocol),
          cost: modelCosts(id, item?.owned_by),
          limit: context ? { ...base.limit, context } : base.limit,
          capabilities: inputs.length > 0 ? { ...base.capabilities, input: inputs, output: ["text"] } : base.capabilities,
        }
      }

      const listedByID = new Map<string, RemoteModel>()
      const listedIDs = new Set<string>()
      for (const item of listed) {
        if (!item || typeof item.id !== "string" || !item.id.trim()) continue
        const id = item.id.trim()
        listedIDs.add(id)
        if (!listedByID.has(id)) listedByID.set(id, item)
      }
      const detectedImageIDs = [...listedByID]
        .filter(([id, item]) => isRemoteImageModel(id, item))
        .map(([id]) => id)
      const imageModelIDs = imageOverride ?? (detectedImageIDs.length ? detectedImageIDs : DEFAULT_IMAGE_MODELS)
      const imageModels = new Set(imageModelIDs)
      const imageInfos = imageModelIDs
        .map((id) => {
          const listedItem = listedByID.get(id)
          const manifestItem = manifest.get(id)
          return buildImage(
            id,
            modelLabel(listedItem ?? manifestItem, id),
            imageReleaseTime(id, listedItem, manifestItem),
          )
        })
        .sort(compareImageModels)
      const speedModels = (base: Model.Info, item?: { owned_by?: unknown }): Model.Info[] => {
        const sourceID = String(base.modelID)
        const info = manifest.get(sourceID)
        const tiers = manifestServiceTiers(info)
        if (tiers.length === 0) return []
        const protocol = detectProtocol(sourceID, item?.owned_by, info !== undefined)
        if (protocol !== "responses" && protocol !== "chat") return []
        const result: Model.Info[] = []
        for (const tier of tiers) {
          const speedID = serviceTierSpeedID(tier.id, tiers)
          const id = `${sourceID}-${speedID}`
          if (seen.has(id) || listedIDs.has(id) || manifest.has(id)) continue
          seen.add(id)
          result.push({
            ...base,
            id: Model.ID.make(id),
            modelID: base.modelID,
            name: `${base.name} ${serviceTierLabel(tier, speedID)}`,
            settings: { ...(base.settings ?? {}), serviceTier: tier.id },
            cost: modelCosts(sourceID, item?.owned_by, tier.id),
            variants: base.variants.map((variant) => ({
              ...variant,
              ...(variant.settings ? { settings: { ...variant.settings } } : {}),
            })),
            experimental: {
              ...(base.experimental ?? {}),
              speed: { base: base.modelID, id: speedID, faster: true },
            },
          })
        }
        return result
      }

      const models: Model.Info[] = []
      for (const [id, item] of listedByID) {
        if (imageModels.has(id)) {
          seen.add(id)
          continue
        }
        if (isRemoteImageModel(id, item)) continue
        seen.add(id)
        const model = build(id, modelLabel(item, id), item)
        models.push(model, ...speedModels(model, item))
      }
      if (models.length === 0) {
        for (const [id, item] of manifest) {
          if (seen.has(id) || imageModels.has(id)) continue
          seen.add(id)
          const model = build(id, modelLabel(item, id), item)
          models.push(model, ...speedModels(model, item))
        }
      }
      return [...models, ...imageInfos]
    }

    const availableImageModels = () =>
      source.models
        .filter((model) => model.type === "image" && String(model.providerID) === PROVIDER_ID)
        .sort(compareImageModels)

    const setPreferredImageModel = async (id: string | undefined) => {
      preferredImageModel = id
      try {
        if (id) await ctx.storage.set(IMAGE_MODEL_STORAGE_KEY, id)
        else await ctx.storage.remove(IMAGE_MODEL_STORAGE_KEY)
      } catch (error) {
        console.error(`[${PLUGIN_ID}] failed to save image model preference:`, error)
      }
      if (!disposed) await ctx.provider.reload()
    }

    const handleImageFormReply = async (data: {
      id: string
      sessionID: string
      answer: Record<string, unknown>
    }) => {
      try {
        const form = await ctx.session.form.get({ sessionID: data.sessionID, formID: data.id })
        if (form.metadata?.plugin !== PLUGIN_ID || form.metadata?.kind !== "image-model") return
        const choice = data.answer.model
        if (typeof choice !== "string") return
        if (choice === "auto") {
          await setPreferredImageModel(undefined)
          return
        }
        const match = availableImageModels().find((model) => String(model.id) === choice)
        if (match) await setPreferredImageModel(String(match.id))
      } catch (error) {
        console.error(`[${PLUGIN_ID}] failed to handle image model selection:`, error)
      }
    }

    await ctx.command.transform((editor) => {
      editor.add({
        name: "image",
        description: "Switch the Sub2API image generation model: /image [model|auto]",
        execute: async ({ sessionID, prompt }) => {
          const text = prompt.text.trim()
          const images = availableImageModels()
          const keyword = text.toLowerCase()
          if (text && keyword !== "list") {
            if (keyword === "auto") {
              await setPreferredImageModel(undefined)
              return
            }
            const requested = keyword.startsWith(`${PROVIDER_ID}/`) ? text.slice(PROVIDER_ID.length + 1) : text
            const match = images.find((model) => String(model.id).toLowerCase() === requested.toLowerCase())
            if (!match) {
              const choices = images.map((model) => String(model.id)).join(", ")
              throw new Error(`Unknown Sub2API image model "${text}". Available: auto${choices ? `, ${choices}` : ""}`)
            }
            await setPreferredImageModel(String(match.id))
            return
          }
          if (images.length === 0) throw new Error("No Sub2API image models are available")
          const current =
            preferredImageModel && images.some((model) => String(model.id) === preferredImageModel)
              ? preferredImageModel
              : "auto"
          await ctx.session.form.create({
            sessionID,
            title: "Select Sub2API image model",
            metadata: { plugin: PLUGIN_ID, kind: "image-model" },
            fields: [
              {
                key: "model",
                title: "Image model",
                type: "string",
                required: true,
                default: current,
                options: [
                  {
                    value: "auto",
                    label: `Auto (${String(images[0].id)})`,
                    description: "Automatically use the newest image model",
                  },
                  ...images.map((model) => {
                    const id = String(model.id)
                    const name = model.name.trim()
                    const label = name && name !== id ? `${name} (${id})` : id
                    const date = model.time.released > 0 ? new Date(model.time.released) : undefined
                    const released = date && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : undefined
                    return { value: id, label, ...(released ? { description: `Released ${released}` } : {}) }
                  }),
                ],
              },
            ],
          })
        },
      })
    })

    const activeCredential = async () => {
      const connection = await ctx.integration.connection.active(integrationID)
      if (!connection) return { connection: undefined, apiKey: undefined, baseURL: fallbackBaseURL }
      try {
        const credential = await ctx.integration.connection.resolve(connection)
        const apiKey =
          credential?.type === "key"
            ? credential.key
            : credential?.type === "oauth"
              ? credential.access
              : undefined
        const credentialBaseURL =
          credential?.type === "key" && credential.metadata && typeof credential.metadata.baseURL === "string"
            ? parseBaseURL(credential.metadata.baseURL)
            : undefined
        return { connection, apiKey, baseURL: credentialBaseURL ?? fallbackBaseURL }
      } catch (error) {
        console.error(`[${PLUGIN_ID}] failed to resolve credential:`, error)
        return { connection, apiKey: undefined, baseURL: fallbackBaseURL }
      }
    }

    let inFlight = false
    let rerun = false
    let warnedMissingBaseURL = false

    const refresh = async (): Promise<void> => {
      if (disposed) return
      if (inFlight) {
        rerun = true
        return
      }
      inFlight = true
      try {
        const { connection, apiKey, baseURL } = await activeCredential()
        if (!connection || !apiKey || !baseURL) {
          if (connection && apiKey && !baseURL && !warnedMissingBaseURL) {
            warnedMissingBaseURL = true
            console.error(
              `[${PLUGIN_ID}] missing base URL: connect again through /connect or set ${BASE_URL_ENV}`,
            )
          }
          if (source.models.length > 0 || source.connection || source.baseURL !== fallbackBaseURL) {
            source.models = []
            source.connection = undefined
            source.baseURL = fallbackBaseURL
            lastSignature = ""
            await ctx.provider.reload()
          }
          return
        }
        warnedMissingBaseURL = false

        let models: Model.Info[]
        try {
          models = await loadModels(apiKey, baseURL)
        } catch (error) {
          console.error(`[${PLUGIN_ID}] failed to refresh models:`, error)
          return
        }

        const signature = JSON.stringify([
          baseURL,
          connection.type,
          connection.type === "credential" ? connection.id : connection.name,
          apiKey,
          models.map((model) => [
            String(model.id),
            String(model.modelID),
            model.type,
            model.name,
            model.package,
            model.settings,
            model.experimental,
            model.cost,
            model.limit.context,
            model.capabilities.input,
            model.capabilities.output,
            model.variants.map((variant) => [String(variant.id), variant.settings, variant.body, variant.headers]),
          ]),
        ])
        if (signature === lastSignature) return

        source.models = models
        source.connection = connection
        source.baseURL = baseURL
        lastSignature = signature
        await ctx.provider.reload()
      } finally {
        inFlight = false
        if (rerun && !disposed) {
          rerun = false
          void refresh()
        }
      }
    }

    await refresh()

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["credential.updated", "credential.switched", "integration.updated", "form.replied"],
          signal: controller.signal,
        })) {
          if (event.type === "form.replied") {
            void handleImageFormReply(event.data)
            continue
          }
          void refresh()
        }
      } catch (error) {
        if (!controller.signal.aborted) console.error(`[${PLUGIN_ID}] event subscription failed:`, error)
      }
    })()

    const timer = setInterval(() => void refresh(), refreshMs)
    return () => {
      disposed = true
      controller.abort()
      clearInterval(timer)
    }
  },
})
