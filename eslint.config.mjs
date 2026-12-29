import js from '@eslint/js';
import importPlugin from 'eslint-plugin-import';
import tseslint from 'typescript-eslint';

const nodeGlobals = {
  AbortController: 'readonly',
  clearTimeout: 'readonly',
  console: 'readonly',
  fetch: 'readonly',
  process: 'readonly',
  setTimeout: 'readonly',
};

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: {
        project: false,
      },
      globals: nodeGlobals,
    },
    plugins: {
      import: importPlugin,
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'import/order': [
        'error',
        {
          groups: ['builtin', 'external', 'internal', ['parent', 'sibling', 'index']],
          pathGroups: [
            {
              pattern: '@/**',
              group: 'internal',
              position: 'before',
            },
          ],
          pathGroupsExcludedImportTypes: ['builtin'],
          'newlines-between': 'always',
          alphabetize: {
            order: 'asc',
            caseInsensitive: true,
          },
        },
      ],
      'import/newline-after-import': 'error',
      'import/no-duplicates': 'error',
      // Temporarily disabled to unblock legacy codebase migration.
      // Re-enable incrementally after targeted refactors.
      'max-lines-per-function': 'off',
      complexity: 'off',
      // Sprint D Phase 2 — discourage direct `process.env.X` reads in
      // `src/`. The env-registry (`src/config/env-registry.ts`) is the
      // SSOT for env access; raw reads create the divergent-fallback-
      // chain class of bug (operator sets X but Memphis can't see it).
      //
      // Level is `warn` initially so the ~59 existing call sites surface
      // for incremental migration in Sprint D Phase 3 without blocking
      // CI today. Promote to `error` once the migration is complete.
      //
      // The selector matches `process.env.<NAME>` (dot or bracket access).
      // Passing `process.env` as an object reference (e.g. into the
      // env-registry's `read(rawEnv)`) is fine — only key-level access
      // trips the rule.
      'no-restricted-syntax': [
        'warn',
        {
          selector:
            "MemberExpression[object.type='MemberExpression'][object.object.name='process'][object.property.name='env']",
          message:
            'Avoid direct `process.env.X` reads — go through `src/config/env-registry.ts`. Pass `rawEnv = process.env` and call the typed accessor (e.g. `MEMPHIS_VOICE_MODE.read(rawEnv)`).',
        },
      ],
    },
  },
  {
    // Allowlist: env-registry is the SSOT for env access. Schema and
    // env-loading helpers don't read `process.env.X` today (they take
    // `rawEnv` as an argument), so they don't need the override; if
    // that ever changes, add them here.
    files: ['src/config/env-registry.ts'],
    rules: {
      'no-restricted-syntax': 'off',
    },
  },
  {
    files: ['tests/**/*.ts', '**/*.test.ts'],
    languageOptions: {
      globals: nodeGlobals,
    },
    plugins: {
      import: importPlugin,
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'import/order': [
        'error',
        {
          groups: ['builtin', 'external', 'internal', ['parent', 'sibling', 'index']],
          pathGroups: [
            {
              pattern: '@/**',
              group: 'internal',
              position: 'before',
            },
          ],
          pathGroupsExcludedImportTypes: ['builtin'],
          'newlines-between': 'always',
          alphabetize: {
            order: 'asc',
            caseInsensitive: true,
          },
        },
      ],
      'import/newline-after-import': 'error',
      'import/no-duplicates': 'error',
    },
  },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    languageOptions: {
      globals: nodeGlobals,
    },
  },
  {
    // Browser assets for the public site (memphis-v5.pl). These run in a
    // page, not in Node, so they need DOM globals rather than nodeGlobals.
    // They are served as static files and never bundled into the runtime.
    files: ['sites/memphis-v5/**/*.js'],
    languageOptions: {
      globals: {
        ...nodeGlobals,
        Blob: 'readonly',
        document: 'readonly',
        IntersectionObserver: 'readonly',
        localStorage: 'readonly',
        location: 'readonly',
        matchMedia: 'readonly',
        navigator: 'readonly',
        performance: 'readonly',
        requestAnimationFrame: 'readonly',
        window: 'readonly',
      },
    },
  },
  {
    // The desktop window's static assets (Tauri webview). Like the public
    // site they run in a browser, not in Node. `app.js` loads first and
    // defines the shared helpers (`$`, `node`, `icon`, `button`, `dialog`,
    // `notify`, `state`, `title`, `recent`, `show`, `paths`, `invoke`) that
    // `panel.js` calls as globals.
    files: ['apps/memphis-desktop/ui/**/*.js'],
    languageOptions: {
      globals: {
        ...nodeGlobals,
        crypto: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        window: 'readonly',
        $: 'readonly',
        button: 'readonly',
        dialog: 'readonly',
        icon: 'readonly',
        invoke: 'readonly',
        node: 'readonly',
        notify: 'readonly',
        paths: 'readonly',
        recent: 'readonly',
        show: 'readonly',
        state: 'readonly',
        title: 'readonly',
      },
    },
  },
  {
    // Paths that are not application source and must never be linted.
    //
    // `sites/` holds the web estate: static HTML, browser JavaScript belonging
    // to a public page, and a generated docs bundle. None of it is part of the
    // Memphis runtime build. Linting it produced hundreds of `no-undef` errors
    // for `document` and `window` in code that runs in a browser rather than in
    // Node — failures carrying no information, on a pre-commit hook that could
    // not be passed at all.
    //
    // Listed here rather than fixed: those files are masters of what production
    // serves, so the site owns them, not the runtime lint.
    ignores: [
      'dist/**',
      '**/dist/**',
      'node_modules/**',
      '**/.venv/**',
      '.tools/**',
      '.memphis-intake/**',
      'reference/**',
      'legacy/**',
      'memphis/**',
      'target/**',
      'sites/**',
      'public/**',
      'sites/memphis-v5/**',
      // Git-ignored scratch. `tmp/` holds ad-hoc measurement scripts and
      // leftovers from aborted runs; it is in .gitignore (line 253) precisely
      // because nothing in it belongs in the repo. Linting it made the
      // pre-commit gate red on files no commit contains, which is how a
      // gate that cannot be passed gets bypassed instead of fixed.
      'tmp/**',
      // Tauri build artifacts: generated JavaScript from the bundled
      // frontend, never source.
      'apps/memphis-desktop/target/**',
      'apps/memphis-desktop/gen/**',
    ],
  },
];
