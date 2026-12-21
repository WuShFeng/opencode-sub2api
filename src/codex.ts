const CODEX_LATEST_URL = "https://registry.npmjs.org/@openai%2Fcodex/latest"
const FALLBACK_CODEX_VERSION = "0.179.0"
const VERSION_TTL_MS = 24 * 60 * 60 * 1000

// Only the public CLI version is shared. Never pass gateway headers or a
// particular account's abort signal to a lookup other accounts may be awaiting.
let cached: { version: string; expires: number } | undefined
let pending: Promise<string> | undefined

async function lookupVersion() {
  try {
    const response = await fetch(CODEX_LATEST_URL, { signal: AbortSignal.timeout(5_000) })
    if (response.ok) {
      const { version } = await response.json()
      if (typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version)) {
        cached = { version, expires: Date.now() + VERSION_TTL_MS }
        return version
      }
    }
  } catch {
    // Offline or malformed registry response: retry on the next discovery.
  }
  return FALLBACK_CODEX_VERSION
}

export async function codexVersion(): Promise<string> {
  if (cached && Date.now() < cached.expires) return cached.version
  pending ??= lookupVersion().finally(() => {
    pending = undefined
  })
  return pending
}
