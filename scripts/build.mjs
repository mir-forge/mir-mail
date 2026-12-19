import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import esbuild from 'esbuild';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, renameSync, rmSync } from 'node:fs';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const root = resolve(__dirname, '..');

async function buildRenderer() {
  console.log('[build] Building renderer entry -> main.js + mir.css ...');
  await build({
    root,
    configFile: false,
    plugins: [vue()],
    build: {
      outDir: root,
      emptyOutDir: false,
      lib: {
        entry: resolve(root, 'src/renderer/index.js'),
        formats: ['es'],
        fileName: () => 'main.js'
      },
      rollupOptions: {
        external: ['vue', 'pinia', 'vue-i18n']
      },
      cssCodeSplit: false,
      target: 'esnext',
      minify: false,
      sourcemap: true
    }
  });

  // Vite lib mode outputs style.css or mir-mail.css depending on package name; normalize to mir.css & main.css
  const candidates = ['mir-mail.css', 'style.css', 'main.css'];
  const targetCss = join(root, 'mir.css');
  for (const name of candidates) {
    const p = join(root, name);
    if (existsSync(p)) {
      if (existsSync(targetCss) && p !== targetCss) rmSync(targetCss);
      renameSync(p, targetCss);
      console.log(`[build] Renamed ${name} -> mir.css`);
      break;
    }
  }
}

async function buildMainAndMcp() {
  console.log('[build] Building main-main.js & mcp-server.js with esbuild ...');
  const sharedExternal = [
    'electron',
    'imapflow',
    'mailparser',
    'nodemailer',
    '@modelcontextprotocol/sdk',
    'zod'
  ];

  await esbuild.build({
    entryPoints: [resolve(root, 'src/main/index.js')],
    outfile: resolve(root, 'main-main.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: true,
    external: sharedExternal
  });

  await esbuild.build({
    entryPoints: [resolve(root, 'src/mcp/server.js')],
    outfile: resolve(root, 'mcp-server.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: true,
    banner: {
      js: '#!/usr/bin/env node'
    },
    external: sharedExternal
  });
}

await buildRenderer();
await buildMainAndMcp();
console.log('[build] Done.');
