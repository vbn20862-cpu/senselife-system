import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// 本機開發時直接執行 netlify/functions/*.mjs（登入、帳號管理、發票判讀…），不用另外跑 netlify dev
// 金鑰讀本機的 ~/.config/senselife/firebase-sa.json（見 netlify/lib/fb-admin.mjs）；只在 dev server 生效，不影響正式建置
function localFunctions() {
  return {
    name: 'local-netlify-functions',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const m = /^\/\.netlify\/functions\/([\w-]+)/.exec(req.url || '')
        if (!m) return next()
        try {
          const chunks = []
          for await (const c of req) chunks.push(c)
          const file = path.resolve(process.cwd(), 'netlify/functions', `${m[1]}.mjs`)
          const mod = await import(`${pathToFileURL(file).href}?t=${Date.now()}`)
          const headers = new Headers()
          for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
          if (!headers.get('origin')) headers.set('origin', `http://${req.headers.host}`)
          const out = await mod.default(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }))
          res.statusCode = out.status
          out.headers.forEach((v, k) => res.setHeader(k, v))
          res.end(Buffer.from(await out.arrayBuffer()))
        } catch (err) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: `本機函式執行失敗：${err.message}` }))
        }
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), localFunctions()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/gcal-proxy': {
        target: 'https://calendar.google.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/gcal-proxy/, ''),
      },
    },
  },
})
