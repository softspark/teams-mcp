// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

/**
 * Checks the licence of everything a user receives: packages installed with
 * teams-mcp, and packages bundled into dist/. With --write it also stores the
 * licence texts of the bundled ones, which their licences ask for.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ALLOWED = new Set(['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0']);
const METAFILE = 'dist/metafile-esm.json';
const OUTPUT = 'dist/THIRD-PARTY-LICENSES.txt';

if (!existsSync(METAFILE)) fail(`${METAFILE} is missing. Run: npm run build`);

const installed = Object.entries(readJson('package-lock.json').packages)
  .filter(([path, entry]) => path !== '' && !entry.dev && !entry.devOptional)
  .map(([path]) => path);
const bundled = [...new Set(Object.keys(readJson(METAFILE).inputs).map(packagePath).filter(Boolean))].sort();
if (installed.length === 0 || bundled.length === 0) fail('No packages found; the check itself is broken.');

const packages = [...new Set([...installed, ...bundled])].map(describe);
const refused = packages.filter((item) => !ALLOWED.has(item.license));
if (refused.length > 0) fail(`Not on the list of licences: ${refused.map((item) => `${item.id} (${item.license})`).join(', ')}`);

if (process.argv.includes('--write')) {
  const parts = bundled.map((path) => `${describe(path).id}\n${'-'.repeat(60)}\n${licenseText(path)}\n`);
  writeFileSync(OUTPUT, `Third-party software bundled into teams-mcp\n\n${parts.join('\n')}`);
}
console.log(`Licences fine: ${installed.length} installed and ${bundled.length} bundled packages.`);

function packagePath(input) {
  return /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+/.exec(input)?.[0];
}

function describe(path) {
  const { name, version, license } = readJson(join(path, 'package.json'));
  return { id: `${name}@${version}`, license: String(license) };
}

function licenseText(path) {
  const file = readdirSync(path).find((name) => /^licen[cs]e/i.test(name));
  if (!file) fail(`${path} has no licence file to pass on.`);
  return readFileSync(join(path, file), 'utf-8').trim();
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function fail(message) {
  console.error(`licenses: ${message}`);
  process.exit(1);
}
