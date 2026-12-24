import plugin from "@opencode/plugin"

type ImageModels = {
  account: string
  current: string
  models: { id: string; name: string }[]
}

type Alias = { credentialID: string; previous: string; label: string }
type Integration = { data: { connections: { type: string; id?: string; label?: string }[] } }

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const Composer = ctx.GetService("Composer")
  const title = "Select Sub2API image model"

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

  async function openPicker() {
    const directory = Composer.Directory()
    const target = directory ? { directory } : undefined
    const result = await Server.RpcAsync<{ output: ImageModels }>("sub2api", "images", {}, target)
    if (!result.ok) return Toast.Error(title, result.error ?? "Failed to load Sub2API image models")
    const data = result.json?.output
    if (!data?.models.length) return Toast.Error(title, "No Sub2API image models are available")
    const model = await Dialog.SelectAsync({
      title,
      value: data.current,
      placeholder: "Search image models",
      options: data.models.map(({ id, name }) => ({
        value: id,
        label: id === data.current ? `✓ ${name}` : name,
      })),
    })
    if (!model || model === data.current) return
    const saved = await Server.RpcAsync("sub2api", "selectImage", { account: data.account, model }, target)
    if (!saved.ok) Toast.Error(title, saved.error ?? "Failed to save Sub2API image model")
  }

  ctx.AddCommand({
    id: "image",
    title,
    description: "Select a Sub2API image model",
    section: "model",
    requiresSession: true,
    run: openPicker,
  })

  // The server exposes /image for clients without this plugin (mobile/web).
  // Desktop's slash picker completes a server command to `/image `; open the
  // picker immediately instead of requiring a second Enter to send it.
  let opening = false
  Composer.TextChanged.Connect((text) => {
    if (opening || text !== "/image ") return
    opening = true
    Composer.SetText("")
    void openPicker().finally(() => {
      opening = false
    })
  })
})
