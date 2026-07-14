import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:5181',
        changeOrigin: true,
      },
      // 设计库预览图（与 server 端 /design-libraries express.static 一致）
      '/design-libraries': {
        target: 'http://localhost:5181',
        changeOrigin: true,
      },
    },
  },
})
