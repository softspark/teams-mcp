// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

/**
 * Apache-2.0 on every surface that declares a licence. npm ships the minified
 * dist/, so the banner of the build is the only marker a user ever sees.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(path, 'utf-8');
const sources = ['src', 'tests', 'scripts', 'relay'].flatMap((directory) =>
  readdirSync(directory, { recursive: true, encoding: 'utf-8' })
    .filter((name) => /(\.(ts|mjs|sh)|Dockerfile)$/.test(name))
    .map((name) => join(directory, name)),
);

describe('licensing', () => {
  it('every source file carries the header', () => {
    expect(sources.length).toBeGreaterThan(50);
    expect(sources.filter((path) => !/(\/\/|#) SPDX-License-Identifier: Apache-2\.0/.test(read(path)))).toEqual([]);
  });

  it('LICENSE is the complete Apache 2.0 text, and NOTICE names the source', () => {
    expect(read('LICENSE')).toMatch(/Version 2\.0, January 2004[\s\S]*END OF TERMS AND CONDITIONS[\s\S]*APPENDIX/);
    expect(read('NOTICE')).toMatch(/Lukasz Krzemien[\s\S]*github\.com\/softspark\/teams-mcp[\s\S]*4\(d\)/);
  });

  it('the package declares the licence and ships its texts', () => {
    const pkg = JSON.parse(read('package.json')) as { license: string; files: string[] };
    expect(pkg.license).toBe('Apache-2.0');
    expect(pkg.files).toEqual(expect.arrayContaining(['LICENSE', 'NOTICE', 'dist/THIRD-PARTY-LICENSES.txt']));
  });

  it('every bundle gets the banner', () => {
    expect(read('tsup.config.ts').match(/banner: \{ js: .*LICENSE_BANNER/g)).toHaveLength(3);
  });
});
