import globals from 'globals';
import pluginJs from '@eslint/js';
import tseslint from 'typescript-eslint';
import pluginReact from 'eslint-plugin-react';
import pluginReactHooks from 'eslint-plugin-react-hooks';
import eslintConfigPrettier from 'eslint-config-prettier';

const eslintConfig = [
  { ignores: ['.next/**', 'node_modules/**', 'next-env.d.ts', 'lib/contracts/generated/**'] },
  { files: ['**/*.{js,mjs,cjs,ts,jsx,tsx}'] },
  { languageOptions: { globals: { ...globals.browser, ...globals.node } } },
  pluginJs.configs.recommended,
  ...tseslint.configs.recommended,
  pluginReact.configs.flat.recommended,
  eslintConfigPrettier,
  {
    plugins: { 'react-hooks': pluginReactHooks },
    settings: { react: { version: 'detect' } },
    rules: {
      // A hook after an early return crashes the page when the condition flips (it did, on the terminal's reload).
      'react-hooks/rules-of-hooks': 'error',
      'react/react-in-jsx-scope': 'off',
      // No HTML from strings, anywhere: the API key sits in this origin's storage (docs/security/AGENT_KEY_REVIEW.md F6).
      'react/no-danger': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    // lib/math is imported by the indexer (its own repository) by relative path: pure TypeScript only, no framework,
    // no `@/` alias, no environment (lib/math/purity.test.ts checks the same).
    files: ['lib/math/**/*.ts'],
    ignores: ['lib/math/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['react', 'react/*', 'react-dom', 'react-dom/*'], message: 'lib/math has no React' },
            { group: ['next', 'next/*', 'next-intl', 'next-intl/*'], message: 'lib/math has no Next' },
            { group: ['wagmi', 'wagmi/*', '@tanstack/*'], message: 'lib/math has no wagmi or react-query' },
            {
              group: ['@/*'],
              message: 'lib/math uses relative imports with the .ts extension (the indexer imports it)',
            },
          ],
        },
      ],
    },
  },
];

export default eslintConfig;
