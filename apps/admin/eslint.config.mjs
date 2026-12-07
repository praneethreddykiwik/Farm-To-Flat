// Minimal lint for the admin console (review #52, 21 Nov 2026): it had no lint at all, in CI or
// locally. eslint:recommended plus the rules of hooks — undefined names, duplicate keys and a hook
// called conditionally are the mistakes that break the page refunds are issued from. Relaxed only
// where today's code trips a rule on purpose, so this passes as-is and CI blocks on new errors.
import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  { ignores: ['node_modules/**', 'dist/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.jsx'],
    plugins: { react, 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser },
    },
    rules: {
      // Without this every component used only in JSX reads as an unused import.
      'react/jsx-uses-vars': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      // The browser's own boxes open at the top of the window and cannot be styled or sized
      // (issue tracker, 4 Dec 2026, row 17). confirmAsk() / promptAsk() in lib/useApi.js are the
      // centred ones; toast() is for messages.
      'no-restricted-globals': [
        'error',
        { name: 'confirm', message: 'Use confirmAsk() from lib/useApi.js.' },
        { name: 'prompt', message: 'Use promptAsk() from lib/useApi.js.' },
        { name: 'alert', message: 'Use toast() from lib/useApi.js.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'window', property: 'confirm', message: 'Use confirmAsk() from lib/useApi.js.' },
        { object: 'window', property: 'prompt', message: 'Use promptAsk() from lib/useApi.js.' },
        { object: 'window', property: 'alert', message: 'Use toast() from lib/useApi.js.' },
      ],
    },
  },
  {
    // The one place the browser's box is still allowed: the fallback inside confirmAsk/promptAsk
    // for a page with no ConfirmHost mounted, so nothing ever goes ahead unasked.
    files: ['src/lib/useApi.js'],
    rules: { 'no-restricted-properties': 'off' },
  },
  {
    files: ['vite.config.js'],
    languageOptions: { globals: { ...globals.node } },
  },
];
