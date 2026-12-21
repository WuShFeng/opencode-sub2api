import plugin from "@opencode/plugin"

type ImageForm = {
  id: string
  sessionID: string
  title: string
  metadata?: { plugin?: string; kind?: string }
  fields: { key: string; default?: string; options?: DialogSelectOption[] }[]
}

type Created = { form?: ImageForm; data?: { form: ImageForm } }
type Alias = { credentialID: string; previous: string; label: string }
type Integration = { data: { connections: { type: string; id?: string; label?: string }[] } }

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")

  Server.OnEvent<Alias | { data: Alias }>("rpc.sub2api.alias").Connect(async (event) => {
    if (event.type !== "rpc.sub2api.alias") return
    const { credentialID, previous, label } = "data" in event.data ? event.data.data : event.data
    const target = { server: event.serverId, directory: event.directory }
    const info = await Server.RequestAsync<Integration>("GET", "/api/integration/sub2api", undefined, target)
    if (!info.ok) return
    const accounts = info.json?.data.connections
    if (!accounts?.some((c) => c.type === "credential" && c.id === credentialID && c.label === previous)) return
    const path = `/api/credential/${Server.EncodeUri(credentialID)}`
    const result = await Server.RequestAsync("PATCH", path, { label }, target)
    if (!result.ok) Toast.Error("Sub2API account alias", result.error)
  })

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
