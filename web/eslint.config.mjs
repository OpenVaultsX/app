import globals from 'globals';
import pluginJs from '@eslint/js';
import tseslint from 'typescript-eslint';
import pluginReact from 'eslint-plugin-react';
import pluginReactHooks from 'eslint-plugin-react-hooks';
import eslintConfigPrettier from 'eslint-config-prettier';

const eslintConfig = [
  { ignores: ['.next/**', 'out/**', 'node_modules/**', 'next-env.d.ts', 'lib/contracts/generated/**'] },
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
    // lib/math is imported by the indexer (its own repository) by relative path, and Node's type stripping resolves no
    // aliases and no extensionless paths: relative .ts imports only (upwards only to the generated contract
    // constants), no packages, no `@/` alias, no environment.
    files: ['lib/math/**/*.ts'],
    ignores: ['lib/math/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\.\\.?/)',
              message: 'lib/math imports no packages and no `@/` alias (the indexer imports it by path)',
            },
            { regex: '^\\.\\.?/.*(?<!\\.ts)$', message: 'lib/math imports relative files with their .ts extension' },
            {
              regex: '^\\.\\./(?!contracts/generated/)',
              message: 'lib/math reaches outside itself only for lib/contracts/generated',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.name='process'][property.name='env']",
          message: 'lib/math reads no environment',
        },
      ],
    },
  },
];

export default eslintConfig;
