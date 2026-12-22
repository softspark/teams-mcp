// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8')) as { version: string };

// The build strips comments, and npm ships dist/, not src/. This banner is the
// only licence marker that reaches the published files.
const LICENSE_BANNER =
  '/*! teams-mcp | Apache-2.0 | Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu) | https://github.com/softspark/teams-mcp */';

const shared = {
  format: 'esm' as const,
  target: 'node20' as const,
  platform: 'node' as const,
  // Everything is bundled except the sign-in library and commander: a security
  // fix in @azure/msal-node must reach users without a new teams-mcp release.
  noExternal: [/^(?!@azure\/|commander$|node:)/],
  external: ['@azure/msal-node', 'commander'],
  splitting: false,
  treeshake: true,
  minify: true,
  define: { __PKG_VERSION__: JSON.stringify(pkg.version) },
};

export default defineConfig([
  {
    ...shared,
    entry: { index: 'src/index.ts' },
    // tsup sets the deprecated baseUrl for its declaration build; TypeScript 6 refuses it otherwise.
    dts: { compilerOptions: { ignoreDeprecations: '6.0' } },
    banner: { js: LICENSE_BANNER },
  },
  {
    ...shared,
    entry: { cli: 'src/cli.ts' },
    // scripts/licenses.mjs reads from it what was bundled; cli contains everything index does.
    metafile: true,
    // The shebang must stay on line 1, so the licence follows it.
    banner: { js: `#!/usr/bin/env node\n${LICENSE_BANNER}` },
  },
  {
    ...shared,
    // The relay runs alone in its container: one file, nothing to install.
    entry: { relay: 'src/relay/main.ts' },
    banner: { js: `#!/usr/bin/env node\n${LICENSE_BANNER}` },
  },
]);
