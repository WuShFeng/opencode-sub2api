import plugin from "@opencode/plugin"

type ImageForm = {
  id: string
  sessionID: string
  metadata?: { plugin?: string; kind?: string }
  fields: { key: string; default?: string; options?: DialogSelectOption[] }[]
}

type ImageModel = { providerID: string; id: string; name?: string }

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const title = "Select Sub2API image model"

  function select(options: DialogSelectOption[], value?: string) {
    return Dialog.SelectAsync({
      title,
      value,
      placeholder: "Search image models",
      options: options.map((option) => ({
        value: option.value,
        label: option.value === value ? `✓ ${option.label}` : option.label,
      })),
    })
  }

  type Created = { form?: ImageForm; data?: { form: ImageForm } }
  Server.OnEvent<Created>("form.created").Connect(async (event) => {
    const form = event.data.form ?? event.data.data?.form
    if (form?.metadata?.plugin !== "sub2api.provider" || form.metadata.kind !== "image-model") return
    const session = Sessions.Routed()
    if (session?.id !== form.sessionID || session.serverId !== event.serverId) return
    const field = form.fields.find((item) => item.key === "model")
    if (!field?.options?.length) return
    const model = await select(field.options, field.default)
    const path = `/api/session/${Server.EncodeUri(session.id)}/form/${Server.EncodeUri(form.id)}`
    const target = { server: session.serverId }
    const result = model
      ? await Server.RequestAsync("POST", `${path}/reply`, { answer: { model } }, target)
      : await Server.RequestAsync("DELETE", path, undefined, target)
    if (!result.ok && result.status !== 404 && result.status !== 409) Toast.Error(title, result.error)
  })

  ctx.AddCommand({
    id: "image",
    title,
    section: "model",
    requiresSession: true,
    async run() {
      const session = Sessions.Routed()
      if (!session) return
      const target = { server: session.serverId, directory: session.directory }
      const result = await Server.RequestAsync<{ data: ImageModel[] }>("GET", "/api/model?types=image", undefined, target)
      if (!result.ok) return Toast.Error(title, result.error)
      const options = result.json?.data
        .filter((model) => model.providerID === "sub2api")
        .map(({ id, name }) => ({ value: id, label: name?.trim() || id }))
      if (!options?.length) return Toast.Error(title, "No Sub2API image models are available")
      const current = Sessions.Routed()
      if (current?.serverId !== session.serverId || current.id !== session.id) return
      const model = await select(options, options[0].value)
      if (!model) return
      const path = `/api/session/${Server.EncodeUri(session.id)}/command`
      const saved = await Server.RequestAsync("POST", path, { name: "image", text: model }, target)
      if (!saved.ok) Toast.Error(title, saved.error)
    },
  })
})
