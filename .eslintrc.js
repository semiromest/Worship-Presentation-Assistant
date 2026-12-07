module.exports = {
  root: true,
  env: { browser: true, es2020: true, node: true },
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:react-hooks/recommended',
    'plugin:react/recommended',
    'plugin:react/jsx-runtime',
  ],
  // perf/ holds local, git-ignored benchmark copies of old sources (its tracked files are .cjs, not linted here).
  ignorePatterns: ['dist', '.eslintrc.cjs', 'dist-electron', 'release', 'site/app', 'perf'],
  parser: '@typescript-eslint/parser',
  plugins: ['react-refresh'],
  rules: {
    'react-refresh/only-export-components': [
      'warn',
      { allowConstantExport: true },
    ],
    // Prefer unknown + narrowing; remaining any is tracked as warnings until it is typed.
    '@typescript-eslint/no-explicit-any': 'warn',
    // Same convention as tsc's noUnusedParameters: a leading underscore marks an intentionally unused name.
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
    // `let timer; const finish = () => clearTimeout(timer); timer = setTimeout(finish)` is intentional.
    'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
  },
  overrides: [
    {
      // Test doubles may stub loosely typed APIs.
      files: ['**/*.test.ts', '**/*.test.tsx'],
      rules: { '@typescript-eslint/no-explicit-any': 'off' },
    },
  ],
  settings: {
    react: {
      version: 'detect',
    },
  },
};
