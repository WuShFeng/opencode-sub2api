import { Plugin } from "@opencode/plugin/tui"
import { sub2apiRpc } from "./dist/rpc.js"

export default Plugin.define({
  id: "sub2api.provider",
  setup(context) {
    const { data, client, ui, keymap } = context
    const rpc = client.rpc(sub2apiRpc)
    const title = "Select Sub2API image model"
    const fail = (error) =>
      ui.toast.show({
        variant: "error",
        title,
        message: typeof error === "object" && error && "message" in error ? String(error.message) : String(error),
      })

    keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "sub2api.image",
          title,
          // The server command is listed too; an exact description match ranks
          // this local command first so Enter opens the picker in one press.
          description: "Image",
          slash: { name: "image" },
          async run() {
            const location = context.location ?? data.location.default()
            let info
            try {
              info = await rpc.images({}, { location })
            } catch (error) {
              fail(error)
              return
            }
            if (!info.models.length) {
              fail("No Sub2API image models are available")
              return
            }
            const model = await ui.dialog.select({
              title,
              current: info.current,
              placeholder: "Search image models",
              options: info.models.map(({ id, name }) => ({
                title: name,
                value: id,
                description: name === id ? undefined : id,
              })),
              search: (query, options) => {
                const value = query.trim().toLowerCase()
                if (!value) return options
                return options.filter((option) =>
                  `${option.title} ${option.description ?? ""} ${option.value}`.toLowerCase().includes(value),
                )
              },
            })
            if (!model || model === info.current) return
            try {
              await rpc.selectImage({ account: info.account, model }, { location })
            } catch (error) {
              fail(error)
            }
          },
        },
      ],
    }))

    const alias = data.on("rpc.sub2api.alias", async ({ data: { credentialID, previous, label }, location }) => {
      try {
        const { data: info } = await client.integration.get({
          integrationID: "sub2api",
          location: { directory: location.directory },
        })
        if (!info.connections.some((c) => c.type === "credential" && c.id === credentialID && c.label === previous)) return
        await client.credential.update({ credentialID, label })
      } catch (error) {
        console.error("[sub2api] account alias:", error)
      }
    })
    return () => {
      alias()
    }
  },
})
