import globals from 'globals';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';

export default tseslint.config(
  {
    // The playground has packages and types of its own
    ignores: ['**/dist', '**/node_modules', 'playground'],
  },
  {
    files: ['**/*.ts'],
    extends: [...tseslint.configs.recommended, prettierConfig],
    languageOptions: {
      globals: {
        ...globals.node,
      },
      parser: tseslint.parser,
      parserOptions: {
        project: true,
      },
    },
    rules: {
      // A flow called without `await` loses its errors.
      '@typescript-eslint/no-floating-promises': 'error',
      // A promise in a condition is always true. Async callbacks, such as event listeners, are fine.
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }],
    },
  },
);
