import { ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type ProxyOptions } from 'vite'

const loopback = '127.0.0.1'
const localPreviewOrigin = `http://${loopback}:28084`

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('.', import.meta.url))
  const env = loadEnv(mode, root, 'VITE_')
  const target = env.VITE_DEV_PROXY_TARGET || `http://${loopback}:8080`
  const port = Number(env.VITE_DEV_PORT || '3001')
  const previewPort = Number(env.VITE_PREVIEW_PORT || '4173')
  const localPreview = env.VITE_DEV_PROXY_LOCAL_PREVIEW === 'true'

  for (const value of [port, previewPort]) {
    if (!Number.isInteger(value) || value < 1 || value > 65_535) {
      throw new Error('Frontend ports must be integers between 1 and 65535')
    }
  }
  if (localPreview && target !== localPreviewOrigin) {
    throw new Error('Local preview requires the existing backend at http://127.0.0.1:28084')
  }

  function proxy(frontendPort: number): Record<string, ProxyOptions> {
    const host = `${loopback}:${frontendPort}`
    const origin = `http://${host}`
    return {
      '^/api(?:/|$)': {
        target,
        changeOrigin: true,
        configure(server) {
          server.on('proxyReq', (upstream, request) => {
            // Preserve the isolated preview's same-origin requirement for requests from this frontend.
            if (localPreview && request.headers.host === host && request.headers.origin === origin
              && request.headers['sec-fetch-site'] === 'same-origin') {
              upstream.setHeader('Origin', localPreviewOrigin)
            }
          })
          server.on('error', (_error, _request, response) => {
            if (!(response instanceof ServerResponse) || response.headersSent || response.writableEnded || response.destroyed) return
            response.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
            response.end(JSON.stringify({ code: 502, reason: 'DEV_PROXY_UNAVAILABLE', message: '开发代理无法连接站点后端。' }))
          })
        },
      },
      '^/v1(?:/|$)': { target, changeOrigin: true, ws: true },
      '^/v1beta(?:/|$)': { target, changeOrigin: true },
      '^/antigravity(?:/|$)': { target, changeOrigin: true },

    }
  }

  return {
    root,
    plugins: [react()],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    server: { host: loopback, port, strictPort: true, proxy: proxy(port) },
    preview: { host: loopback, port: previewPort, strictPort: true, proxy: proxy(previewPort) },
    build: { outDir: 'dist' },
  }
})
