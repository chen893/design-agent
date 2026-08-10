import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const DEFAULT_WEB_PORT = 5180
const DEFAULT_SERVER_ORIGIN = 'http://localhost:5181'

function parsePort(value: string | undefined): number {
  if (!value?.trim()) return DEFAULT_WEB_PORT
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('DESIGN_AGENT_WEB_PORT must be an integer between 1 and 65535')
  }
  return port
}

function parseServerOrigin(value: string | undefined): string {
  const candidate = value?.trim() || DEFAULT_SERVER_ORIGIN
  const url = new URL(candidate)
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:')
    || url.username
    || url.password
    || (url.pathname !== '/' && url.pathname !== '')
    || url.search
    || url.hash
  ) {
    throw new Error('DESIGN_AGENT_SERVER_ORIGIN must be an HTTP(S) origin without a path')
  }
  return url.origin
}

export default defineConfig(({ mode }) => {
  const envDir = searchForWorkspaceRoot(process.cwd())
  const fileEnv = loadEnv(mode, envDir, '')
  const webPort = parsePort(process.env.DESIGN_AGENT_WEB_PORT ?? fileEnv.DESIGN_AGENT_WEB_PORT)
  const serverOrigin = parseServerOrigin(
    process.env.DESIGN_AGENT_SERVER_ORIGIN ?? fileEnv.DESIGN_AGENT_SERVER_ORIGIN,
  )

  return {
    envDir,
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      port: webPort,
      host: true,
      proxy: {
        '/api': {
          target: serverOrigin,
          changeOrigin: true,
        },
        '/design-libraries': {
          target: serverOrigin,
          changeOrigin: true,
        },
      },
    },
  }
})
