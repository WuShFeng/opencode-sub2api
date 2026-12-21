import { Plugin } from "@opencode/plugin/tui"

export default Plugin.define({
  id: "sub2api.provider",
  setup({ data }) {
    return data.on("form.created", ({ data: { form }, location }) => {
      if (location || form.metadata?.plugin !== "sub2api.provider" || form.metadata.kind !== "image-model") return
      data.session.form.invalidate(form.sessionID)
      void data.session.form.sync(form.sessionID).catch((error) => console.error("[sub2api] image picker:", error))
    })
  },
})
