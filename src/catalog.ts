import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import type { Model, Plugin } from "@opencode/plugin"

const VERSION = 1
type Connection = NonNullable<Awaited<ReturnType<Plugin.Context["integration"]["connection"]["active"]>>>
type Source = Map<string, Record<string, unknown>>
type ProjectModel = (id: string, item: Record<string, unknown>, manifest: boolean) => Record<string, unknown>
type CatalogRecord = { version: number; data: string; mac: string }
type Slot = { key: string; generation: number; pending: Promise<void> }

function pairs<T>(rows: unknown, decode: (value: unknown, id: string) => T) {
  if (!Array.isArray(rows)) throw new Error()
  const result = new Map<string, T>()
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2) throw new Error()
    const [id, value] = row
    if (typeof id !== "string" || !id || id.trim() !== id || result.has(id)) throw new Error()
    result.set(id, decode(value, id))
  }
  return result
}

function prices(rows: unknown): Model.Info["cost"] {
  if (!Array.isArray(rows)) throw new Error()
  let previous = 0
  return rows.map((row, index) => {
    if (!Array.isArray(row) || row.length !== 5) throw new Error()
    const [input, output, read, write, size] = row
    if (![input, output, read, write].every((n) => Number.isFinite(n) && n >= 0)) throw new Error()
    const base = { input, output, cache: { read, write } }
    if (index === 0 && size === null) return base
    if (!index || !Number.isSafeInteger(size) || size <= previous) throw new Error()
    previous = size
    return { ...base, tier: { type: "context" as const, size } }
  })
}

function decode(data: string, project: ProjectModel) {
  const parsed = JSON.parse(data)
  const source = (rows: unknown, manifest: boolean) => pairs(rows, (item, id) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error()
    return project(id, item as Record<string, unknown>, manifest)
  })
  const listed = source(parsed.listed, false)
  const manifest = source(parsed.manifest, true)
  if (!listed.size || !manifest.size) throw new Error()
  const costs = pairs(parsed.costs, prices)
  const released = pairs(parsed.released, (value) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error()
    return value
  })
  return { data, listed, manifest, costs, released }
}

export type RestoredCatalog = ReturnType<typeof decode>

export function createCatalogCache(storage: Plugin.Context["storage"], project: ProjectModel) {
  // Serialize writes and removals per connection, including across account switches.
  const slots = new Map<string, Slot>()
  let closed = false
  const slotFor = (type: string, id: string) => {
    const key = "modelCatalog/" + createHash("sha256").update(JSON.stringify([type, id])).digest("hex")
    let slot = slots.get(key)
    if (!slot) {
      slot = { key, generation: 0, pending: Promise.resolve() }
      slots.set(key, slot)
    }
    return slot
  }
  const enqueue = (slot: Slot, operation: () => Promise<void>) => {
    slot.pending = slot.pending.then(operation).catch(() => {})
    return slot.pending
  }
  const erase = async (key: string) => {
    try {
      await storage.remove(key)
    } catch {
      // Invalidate the old value if deletion is unavailable but writes still work.
      await storage.set(key, null)
    }
  }
  const remove = async (id: string) => {
    if (closed) return
    const slot = slotFor("credential", id)
    slot.generation++
    await enqueue(slot, () => erase(slot.key))
  }

  const open = (connection: Connection, apiKey: string, url: string, efforts?: string[], images?: string[]) => {
    const slot = slotFor(connection.type, connection.type === "credential" ? connection.id : connection.name)
    const generation = slot.generation
    const sign = (data: string) => createHmac("sha256", apiKey)
      .update(JSON.stringify([VERSION, slot.key, url, efforts, images, data])).digest("hex")
    let saved: string | undefined

    const read = async (signal: AbortSignal) => {
      try {
        await slot.pending
        if (signal.aborted || generation !== slot.generation) return
        const row = await storage.get(slot.key)
        if (!row) saved = ""
        if (signal.aborted || generation !== slot.generation || !row || typeof row !== "object" || !("version" in row)) return
        if (Object.keys(row).length !== 3) return
        if (row.version !== VERSION || typeof row.data !== "string" || typeof row.mac !== "string") return
        if (row.mac.length !== 64 || !timingSafeEqual(Buffer.from(row.mac), Buffer.from(sign(row.data)))) return
        const catalog = decode(row.data, project)
        saved = row.mac
        return catalog
      } catch {
        // Storage is optional. Never log a failed record, its binding or host errors.
      }
    }

    // Capture only the two model sources and derived numeric metadata, never SDK settings.
    const snapshot = (
      listed: Source, manifest: Source, models: { chat: Model.Info[]; images: Model.Info[] }, releases: Map<string, number>,
    ) => {
      if (!listed.size || !manifest.size || (!models.chat.length && !models.images.length)) return
      try {
        const data = JSON.stringify({
          listed: [...listed].map(([id, item]) => [id, project(id, item, false)]),
          manifest: [...manifest].map(([id, item]) => [id, project(id, item, true)]),
          costs: models.chat.map(({ id, cost }) => [id, cost.map(({ input, output, cache, tier }) =>
            [input, output, cache.read, cache.write, tier?.size ?? null])]),
          released: models.images.map(({ id }) => [id, releases.get(id) ?? 0]),
        }, (field, value) => {
          if (typeof value === "string" && (
            value.includes(apiKey) || /:\/\/|\bhttps?:|\bauthorization\s*:|\bbearer\s|[\x00-\x1f]/i.test(value)
          )) throw new Error()
          if (typeof value === "number" && (!Number.isFinite(value) || value < 0)) throw new Error()
          if (field.endsWith("context_window") && value !== undefined && !Number.isSafeInteger(value)) throw new Error()
          return value
        })
        return { version: VERSION, data, mac: sign(data) }
      } catch {
        // A newly published but unsafe inventory must invalidate an older snapshot.
      }
    }

    const save = (record: CatalogRecord | undefined) => {
      const next = record?.mac ?? ""
      if (closed || generation !== slot.generation || saved === next) return
      saved = next
      void enqueue(slot, async () => {
        if (generation !== slot.generation) return
        try {
          if (record) await storage.set(slot.key, record)
          else await erase(slot.key)
        } catch {
          if (saved === next) saved = undefined
          if (record) await erase(slot.key)
        }
      })
    }
    return { read, snapshot, save }
  }

  const close = async () => {
    closed = true
    await Promise.all([...slots.values()].map((slot) => slot.pending))
  }
  return { open, remove, close }
}
