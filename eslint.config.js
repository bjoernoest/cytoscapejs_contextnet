import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'demo-dist', '**/.venv', '.claude', 'examples', 'python', 'datasets', 'docs', 'node_modules', 'scripts/capture-figures.js'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // cytoscape and the optional peers are loosely typed at the boundaries
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
);
