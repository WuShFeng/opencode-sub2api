import type { Plugin } from "@opencode/plugin"

export const imagePreferenceKey = (id: string) => `imageModel/${id}`

type Alias = { credentialID: string; previous: string; label: string }

export async function accountUpdates(
  ctx: Plugin.Context,
  integrationID: string,
  emitAlias: (alias: Alias) => Promise<void>,
  removeCatalog: (credentialID: string) => Promise<void>,
) {
  const credentials = async () => {
    const { data } = await ctx.integration.get({ integrationID })
    return data.connections.filter((item) => item.type === "credential")
  }
  // Manual renames also emit credential.updated. Only initialize new IDs.
  const known = new Set((await credentials()).map((item) => item.id))
  return async (credentialID: string) => {
    const account = (await credentials()).find((item) => item.id === credentialID)
    if (!account) {
      known.delete(credentialID)
      await Promise.all([removeCatalog(credentialID), ctx.storage.remove(imagePreferenceKey(credentialID))])
      return
    }
    if (known.has(credentialID)) return
    known.add(credentialID)
    if (account.method !== "key" || !/^Sub2API(?: \d+)?$/.test(account.label)) return
    const value = await ctx.integration.connection.resolve(account)
    const alias = value?.type === "key" ? value.metadata?.accountAlias : undefined
    const label = typeof alias === "string" ? alias.trim() : ""
    if (label && label !== account.label) await emitAlias({ credentialID, previous: account.label, label })
  }
}
