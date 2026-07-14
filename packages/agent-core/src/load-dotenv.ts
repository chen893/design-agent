/**
 * Load repo-root `.env` into process.env (does not override existing vars).
 * No dotenv dependency — Node 22 friendly, server 启动时调用一次即可。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from './paths.js'

export function loadRepoDotEnv(root: string = REPO_ROOT): string | null {
  const path = join(root, '.env')
  if (!existsSync(path)) {
    console.log(`[env] no .env at ${path}`)
    return null
  }

  let loaded = 0
  for (const rawLine of readFileSync(path, 'utf-8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let val = line.slice(eq + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"'))
      || (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    if (process.env[key] === undefined) {
      process.env[key] = val
      loaded += 1
    }
  }

  const imageProvider = process.env.IMAGE_PROVIDER || '(auto)'
  const hasMiniMax = Boolean(process.env.MINIMAX_API_KEY?.trim())
  console.log(
    `[env] loaded ${loaded} key(s) from ${path}`
    + ` | IMAGE_PROVIDER=${imageProvider}`
    + ` | MINIMAX_API_KEY=${hasMiniMax ? 'set' : 'MISSING'}`,
  )
  return path
}
