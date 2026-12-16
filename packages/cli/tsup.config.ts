import { fileURLToPath } from 'node:url'
import { defineConfig } from 'tsup'
import { readStarterFiles } from './src/workspace/starterFiles'

const sdkDeviceSource = fileURLToPath(new URL('../sdk/src/device/index.ts', import.meta.url))
const sdkClientSource = fileURLToPath(new URL('../sdk/src/client/index.ts', import.meta.url))
const sdkStoreSource = fileURLToPath(new URL('../sdk/src/store/index.ts', import.meta.url))

// 分别打包 ESM bin 和可选 Pi 扩展(node22 目标);banner 注入 shebang 使 dist/index.js 可直接执行。
export default defineConfig({
  define: { __TB_STARTER__: JSON.stringify(readStarterFiles()) },
  entry: { 'index': 'src/index.ts', 'agent-pi': 'src/agent/pi.ts', 'project-pi': 'src/project/pi.ts' },
  external: ['@earendil-works/pi-coding-agent'],
  format: ['esm'],
  target: 'node22',
  clean: true,
  splitting: false,
  minify: false,
  noExternal: [
    '@hono/node-server',
    '@tool-bridge/app',
    '@tool-bridge/core',
    '@tool-bridge/sdk',
    '@tool-bridge/sdk/client',
    '@tool-bridge/sdk/device',
    '@tool-bridge/sdk/store',
    'chokidar',
  ],
  // 每个入口是单文件产物。workspace 内直接从 SDK 源入口打包，避免把 SDK
  // 已内联的 core/zod 产物再嵌一遍；源码仍只能通过同一公开子入口导入。
  esbuildOptions(options) {
    options.alias = {
      ...options.alias,
      '@tool-bridge/sdk/client': sdkClientSource,
      '@tool-bridge/sdk/device': sdkDeviceSource,
      '@tool-bridge/sdk/store': sdkStoreSource,
    }
  },
  banner: { js: '#!/usr/bin/env node' },
})
