import { Plugin } from "@opencode/plugin/tui"

export default Plugin.define({
  id: "sub2api.provider",
  setup({ data, client }) {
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
    const image = data.on("form.created", ({ data: { form }, location }) => {
      if (location || form.metadata?.plugin !== "sub2api.provider" || form.metadata.kind !== "image-model") return
      data.session.form.invalidate(form.sessionID)
      void data.session.form.sync(form.sessionID).catch((error) => console.error("[sub2api] image picker:", error))
    })
    return () => {
      alias()
      image()
    }
  },
})
