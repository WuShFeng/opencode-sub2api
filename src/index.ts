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
}

type RemoteManifestModel = {
  slug?: unknown
  id?: unknown
  display_name?: unknown
  name?: unknown
  supported_reasoning_levels?: unknown
  service_tiers?: unknown
  context_window?: unknown
  max_context_window?: unknown
  input_modalities?: unknown
}

type ServiceTier = {
  id: string
  name?: string
}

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

function isImageModelId(id: string) {
  const name = id.toLowerCase()
  return /^(?:gpt-image-|chatgpt-image|dall-e-)/.test(name)
}

function isRemoteImageModel(item: RemoteModel) {
  if (typeof item.id === "string" && isImageModelId(item.id.trim())) return true
  const type = typeof item.type === "string" ? item.type.toLowerCase() : ""
  return type === "image" || type === "images" || type === "image_generation"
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

function normalizeEffortOverride(input: unknown): string[] | undefined {
  if (input === false) return []
  if (!Array.isArray(input)) return undefined
  return uniqueStrings(input)
}

function normalizeImageOverride(input: unknown): string[] | undefined {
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

function modelLabel(item: { display_name?: unknown; name?: unknown }, fallback: string) {
  if (typeof item.display_name === "string" && item.display_name.trim()) return item.display_name.trim()
  if (typeof item.name === "string" && item.name.trim()) return item.name.trim()
  return fallback
}

function errorMessage(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason)
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Sub2APIOptions
    const refreshMs = normalizeRefreshMs(options.refreshMs)
    const effortOverride = normalizeEffortOverride(options.efforts)
    const imageOverride = normalizeImageOverride(options.imageModels)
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

    type ActiveConnection = Awaited<ReturnType<typeof ctx.integration.connection.active>>
    const source: { models: Model.Info[]; connection: ActiveConnection; baseURL: string | undefined } = {
      models: [],
      connection: undefined,
      baseURL: fallbackBaseURL,
    }
    let lastSignature = ""

    await ctx.provider.transform((editor) => {
      editor.add({
        info: {
          ...Provider.Info.empty(providerID),
          name: PROVIDER_NAME,
          integrationID,
          package: OPENAI_RESPONSES_PACKAGE,
          settings: source.baseURL ? { baseURL: source.baseURL } : {},
        },
        models: source.models,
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

      const [listResult, manifestResult] = await Promise.allSettled([
        fetchJson("/models"),
        fetchJson("/models?format=codex"),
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

      const seen = new Set<string>()
      const buildImage = (id: string, label: string): Model.Info => {
        const base = Model.Info.default(providerID, Model.ID.make(id))
        return {
          ...base,
          type: "image",
          package: IMAGE_PACKAGE,
          name: label,
          variants: [],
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
        const context = positiveInt(info?.context_window)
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
          limit: context ? { ...base.limit, context } : base.limit,
          capabilities: inputs.length > 0 ? { ...base.capabilities, input: inputs, output: ["text"] } : base.capabilities,
        }
      }

      const detectedImageIDs = uniqueStrings(
        listed
          .filter((item) => item && typeof item.id === "string" && isRemoteImageModel(item))
          .map((item) => item.id as string),
      )
      const imageModelIDs =
        imageOverride !== undefined
          ? imageOverride
          : detectedImageIDs.length > 0
            ? detectedImageIDs
            : DEFAULT_IMAGE_MODELS
      const imageModels = new Set(imageModelIDs)

      const listedIDs = new Set<string>()
      for (const item of listed) {
        if (item && typeof item.id === "string" && item.id.trim()) listedIDs.add(item.id.trim())
      }
      const speedModels = (base: Model.Info, item?: RemoteModel): Model.Info[] => {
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
      for (const item of listed) {
        if (!item || typeof item.id !== "string") continue
        const id = item.id.trim()
        if (!id || seen.has(id)) continue
        if (imageModels.has(id)) {
          seen.add(id)
          models.push(buildImage(id, modelLabel(item, id)))
          continue
        }
        if (isRemoteImageModel(item)) continue
        seen.add(id)
        const model = build(id, modelLabel(item, id), item)
        models.push(model, ...speedModels(model, item))
      }
      if (models.length === 0) {
        for (const [id, item] of manifest) {
          if (seen.has(id) || imageModels.has(id)) continue
          seen.add(id)
          const model = build(id, modelLabel(item, id))
          models.push(model, ...speedModels(model))
        }
      }
      for (const id of imageModelIDs) {
        if (seen.has(id)) continue
        seen.add(id)
        const info = manifest.get(id)
        models.push(buildImage(id, info ? modelLabel(info, id) : id))
      }
      return models
    }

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

    let disposed = false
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
        for await (const _event of ctx.event.subscribe({
          types: ["credential.updated", "credential.switched", "integration.updated"],
          signal: controller.signal,
        })) {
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
