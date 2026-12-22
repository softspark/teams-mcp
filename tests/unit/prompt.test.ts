// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { PassThrough } from 'node:stream';

import { expect, it, vi } from 'vitest';

import { openHiddenPrompt } from '../../src/cli/prompt.js';

const LONG = `http://localhost:50000/?code=${'x'.repeat(6000)}`;
const PATIENT = 5000;

it('reads line by line, also long ones and several that come at once', async () => {
  const input = new PassThrough();
  const prompt = openHiddenPrompt(input);
  input.write(`${LONG}\nsecond\n`);
  expect(await prompt.read(PATIENT)).toBe(LONG);
  expect(await prompt.read(PATIENT)).toBe('second');
  input.end();
  expect(await prompt.read(PATIENT)).toBeNull();
});

it('gives up when the time is over', async () => {
  const prompt = openHiddenPrompt(new PassThrough());
  expect(await prompt.read(5)).toBeNull();
  prompt.close();
});

it('shows nothing in a terminal, and ends with Ctrl+C', async () => {
  const written = vi.spyOn(process.stdout, 'write');
  const terminal = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() });
  const prompt = openHiddenPrompt(terminal);
  expect(terminal.setRawMode).toHaveBeenCalledWith(true);
  terminal.write(`${LONG}\r`);
  expect(await prompt.read(PATIENT)).toBe(LONG);
  terminal.write('\u0003');
  expect(await prompt.read(PATIENT)).toBeNull();
  expect(terminal.setRawMode).toHaveBeenLastCalledWith(false);
  expect(written).not.toHaveBeenCalled();
  written.mockRestore();
});
