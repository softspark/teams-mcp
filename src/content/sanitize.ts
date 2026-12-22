// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

/**
 * Text written by other people is data. Characters that hide or reorder text
 * are removed, so that what a model reads is what a person would see.
 */

// Control characters, bidirectional overrides, zero-width characters, tag
// characters and variation selectors that can smuggle invisible text. The
// zero-width joiner stays: emoji and several scripts need it.
const HIDDEN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u{E0000}-\u{E0FFF}]/gu;

export const MAX_TEXT = 8000;
const MAX_LABEL = 200;

export function stripHidden(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(HIDDEN, '');
}

/** A name, topic or file name: one line, bounded. */
export function cleanLabel(text: string | null | undefined): string {
  const line = stripHidden(text ?? '').replace(/[\s\u2028\u2029]+/g, ' ').trim();
  return line.length > MAX_LABEL ? `${line.slice(0, MAX_LABEL)}…` : line;
}

export function shorten(text: string, max: number = MAX_TEXT): { text: string; shortened: boolean } {
  return text.length > max ? { text: `${text.slice(0, max)}…`, shortened: true } : { text, shortened: false };
}

/** An image in markdown makes some clients fetch an address the sender chose. */
export function defuseImages(text: string): string {
  return text.replace(/!\[/g, '!\\[');
}
