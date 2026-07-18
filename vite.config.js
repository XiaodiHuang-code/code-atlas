import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, process.cwd(), '')
  const apiPort = environment.PORT || process.env.PORT || '3001'
  const apiTarget = environment.VITE_API_PROXY_TARGET
    || process.env.VITE_API_PROXY_TARGET
    || `http://localhost:${apiPort}`

  return {
    plugins: [react()],
    optimizeDeps: {
      include: ['monaco-editor'],
    },
    server: {
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          secure: false,
        },
      },
    },
  }
})
