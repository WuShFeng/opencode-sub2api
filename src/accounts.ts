import { Rpc, type Plugin } from "@opencode/plugin"

// Only clients can apply the key form's alias to the native account label.
export const sub2apiRpc = Rpc.define({
  id: "sub2api",
  methods: {
    images: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          current: { type: "string" },
          models: {
            type: "array",
            items: {
              type: "object",
              properties: { id: { type: "string" }, name: { type: "string" } },
              required: ["id", "name"],
              additionalProperties: false,
            },
          },
        },
        required: ["current", "models"],
        additionalProperties: false,
      },
      errors: {
        unavailable: { type: "object", additionalProperties: false },
      },
    },
    selectImage: {
      input: {
        type: "object",
        properties: { model: { type: "string" } },
        required: ["model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { model: { type: "string" } },
        required: ["model"],
        additionalProperties: false,
      },
      errors: {
        unavailable: { type: "object", additionalProperties: false },
        unknown: {
          type: "object",
          properties: { model: { type: "string" } },
          required: ["model"],
          additionalProperties: false,
        },
      },
    },
  },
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

type Alias = { credentialID: string; previous: string; label: string }

export async function accountUpdates(
  ctx: Plugin.Context,
  integrationID: string,
  emitAlias: (alias: Alias) => Promise<void>,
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
      await ctx.storage.remove(imagePreferenceKey(credentialID))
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
