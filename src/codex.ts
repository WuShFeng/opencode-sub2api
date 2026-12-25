const CODEX_LATEST_URL = "https://registry.npmjs.org/@openai%2Fcodex/latest"
const FALLBACK_CODEX_VERSION = "0.179.0"
const VERSION_TTL_MS = 24 * 60 * 60 * 1000

// Cache is scoped to one plugin setup and shared across its accounts.
export function createCodexVersion() {
  let cached: { version: string; expires: number } | undefined
  let pending: Promise<string> | undefined

  async function lookupVersion() {
    try {
      const response = await fetch(CODEX_LATEST_URL, { signal: AbortSignal.timeout(5_000) })
      if (!response.ok) {
        await response.body?.cancel()
        return FALLBACK_CODEX_VERSION
      }
      const { version } = await response.json()
      if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return FALLBACK_CODEX_VERSION
      cached = { version, expires: Date.now() + VERSION_TTL_MS }
      return version
    } catch {
      return FALLBACK_CODEX_VERSION
    }
  }

  return async function codexVersion(): Promise<string> {
    if (cached && Date.now() < cached.expires) return cached.version
    pending ??= lookupVersion().finally(() => {
      pending = undefined
    })
    return pending
  }
}
