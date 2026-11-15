import { defineConfig } from 'vite';

const here = new URL('.', import.meta.url).pathname;

export default defineConfig({
  root: `${here}demo`,
  base: './',
  build: { outDir: `${here}demo-dist`, emptyOutDir: true },
});
