/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    lib: {
      entry: 'src/index.ts',
      name: 'cytoscapeCompartments',
      fileName: 'cytoscape-compartments',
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
