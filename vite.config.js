import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// Shown in the menu: index.html reads it as %VITE_VERSION%.
process.env.VITE_VERSION = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')).version;

export default defineConfig({
  root: 'client',
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 900 },
});
