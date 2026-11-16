/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    lib: {
      entry: 'src/index.ts',
      name: 'cytoscapeContextnet',
      fileName: 'cytoscape-contextnet',
      formats: ['es', 'umd'],
    },
    rollupOptions: {
      external: ['cytoscape', 'cytoscape-fcose', 'cytoscape-bubblesets'],
      output: {
        globals: {
          cytoscape: 'cytoscape',
          'cytoscape-fcose': 'cytoscapeFcose',
          'cytoscape-bubblesets': 'cytoscapeBubblesets',
        },
        exports: 'named',
      },
    },
    sourcemap: true,
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
