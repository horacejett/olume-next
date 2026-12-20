import desktop from '../../../apps/desktop/eslint.config.mjs';

export default [
  ...desktop,
  {
    files: ['plugins/olume-meetings/*.js'],
    languageOptions: {
      globals: Object.fromEntries(
        [
          'document',
          'navigator',
          'window',
          'File',
          'TextEncoder',
          'TextDecoder',
          'AbortSignal',
          'Option',
          'atob',
          'crypto',
          'btoa',
          'URL',
          'Audio',
          'fetch',
          'AbortController',
          'BroadcastChannel',
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'cindy',
        ].map((name) => [name, 'readonly']),
      ),
    },
  },
];
