import plugin from "@opencode/plugin"

type ImageForm = {
  id: string
  sessionID: string
  title: string
  metadata?: { plugin?: string; kind?: string }
  fields: { key: string; default?: string; options?: DialogSelectOption[] }[]
}

type Created = { form?: ImageForm; data?: { form: ImageForm } }

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")

  Server.OnEvent<Created>("form.created").Connect(async (event) => {
    const form = event.data.form ?? event.data.data?.form
    if (form?.metadata?.plugin !== "sub2api.provider" || form.metadata.kind !== "image-model") return
    const session = Sessions.Routed()
    if (session?.id !== form.sessionID || session.serverId !== event.serverId) return
    const field = form.fields.find((item) => item.key === "model")
    if (!field?.options?.length) return
    const model = await Dialog.SelectAsync({
      title: form.title,
      value: field.default,
      placeholder: "Search image models",
      options: field.options.map(({ value, label }) => ({
        value,
        label: value === field.default ? `✓ ${label}` : label,
      })),
    })
    const path = `/api/session/${Server.EncodeUri(session.id)}/form/${Server.EncodeUri(form.id)}`
    const target = { server: session.serverId }
    const result = model
      ? await Server.RequestAsync("POST", `${path}/reply`, { answer: { model } }, target)
      : await Server.RequestAsync("DELETE", path, undefined, target)
    if (!result.ok && result.status !== 404 && result.status !== 409) Toast.Error(form.title, result.error)
  })
})
