import { Rpc } from "@opencode/plugin"

export const sub2apiRpc = Rpc.define({
  id: "sub2api",
  methods: {
    images: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          account: { type: "string" },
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
        required: ["account", "current", "models"],
        additionalProperties: false,
      },
      errors: {
        unavailable: { type: "object", additionalProperties: false },
      },
    },
    selectImage: {
      input: {
        type: "object",
        properties: { account: { type: "string" }, model: { type: "string" } },
        required: ["account", "model"],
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
        stale: { type: "object", additionalProperties: false },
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
