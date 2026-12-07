import { defineConfig } from 'vitest/config'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5180,
  },
  build: {
    target: 'es2022',
    // 大厅和档案共用的矢量缩略图独立缓存，避免把图像文本装入首屏 JS。
    assetsInlineLimit(filePath) {
      if (filePath.includes('/assets/vehicles/') && filePath.endsWith('.svg')) return false
    },
    sourcemap: process.env.VITE_SOURCEMAP === 'true',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/three/')) return 'vendor-three'
          if (id.endsWith('/src/core/asteroid/ho3RehearsalData.ts')) return 'ho3RehearsalData'
          // 两域共用的顶层基础模块合包，天体专属子目录仍由动态入口分割。
          if (/\/src\/core\/[^/]+\.ts$/.test(id)) return 'core'
        },
      },
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
})
