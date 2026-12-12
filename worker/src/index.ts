// The Worker entry. Only the default export: workerd refuses any other named export from this module.
import { handle, type Env } from './app'
import { handleSupportEmail } from './support'

export default {
  fetch: (request, env, ctx) => handle(request, env, ctx, { fetch: globalThis.fetch.bind(globalThis), now: Date.now, cache: caches.default }),
  email: (message, env) => handleSupportEmail(message, env, { fetch: globalThis.fetch.bind(globalThis), now: Date.now })
} satisfies ExportedHandler<Env>
