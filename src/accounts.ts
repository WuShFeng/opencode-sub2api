import { Rpc, type Plugin } from "@opencode/plugin"

// The key form is stored as credential metadata. Only clients can update the
// native account label, so send them just the public ID and the proposed name.
const accounts = Rpc.define({
  id: "sub2api",
  methods: {},
  events: {
    alias: {
      schema: {
        type: "object",
        properties: { credentialID: { type: "string" }, previous: { type: "string" }, label: { type: "string" } },
        required: ["credentialID", "previous", "label"],
        additionalProperties: false,
      },
    },
  },
})

export const imagePreferenceKey = (id: string) => `imageModel/${id}`

export async function accountUpdates(ctx: Plugin.Context, integrationID: string) {
  const rpc = await ctx.rpc.register(accounts, {})
  const connections = async () => (await ctx.integration.get({ integrationID })).data.connections
  // credential.updated also fires on manual renames and deletion. Only apply
  // the original form answer to IDs added after this instance started.
  const known = new Set((await connections()).flatMap((item) => item.type === "credential" ? [item.id] : []))
  return async (credentialID: string) => {
    const account = (await connections()).find((item) => item.type === "credential" && item.id === credentialID)
    if (!account) {
      known.delete(credentialID)
      await ctx.storage.remove(imagePreferenceKey(credentialID))
      return
    }
    if (known.has(credentialID)) return
    known.add(credentialID)
    if (account.type !== "credential" || account.method !== "key" || !/^Sub2API(?: \d+)?$/.test(account.label)) return
    const value = await ctx.integration.connection.resolve(account)
    const alias = value?.type === "key" ? value.metadata?.accountAlias : undefined
    const label = typeof alias === "string" ? alias.trim() : ""
    if (label && label !== account.label) await rpc.events.emit("alias", { credentialID, previous: account.label, label })
  }
}
