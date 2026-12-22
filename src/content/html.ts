// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

/** Teams message HTML to markdown, and markdown-free text to Teams HTML. */

import { hostedPictureId } from './pictures.js';
import { defuseImages, stripHidden } from './sanitize.js';

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—',
};

const DROPPED_CONTENT = new Set(['script', 'style', 'head', 'title']);
const WRAPPERS: Readonly<Record<string, string>> = {
  b: '**', strong: '**', i: '_', em: '_', s: '~~', strike: '~~', del: '~~', code: '`',
};
const BLOCKS = new Set(['p', 'div', 'table', 'tr', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function decodeEntities(text: string): string {
  const decoded = text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (!name.startsWith('#')) return ENTITIES[name.toLowerCase()] ?? whole;
    const isHex = name[1]?.toLowerCase() === 'x';
    const code = Number.parseInt(name.slice(isHex ? 2 : 1), isHex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
  return decoded.replaceAll(PLACEHOLDER, '');
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

interface Tag {
  readonly name: string;
  readonly closing: boolean;
  readonly source: string;
}

const IMAGE = '[image]';
/** Holds the place of a picture until the text is finished. Messages cannot contain it, see `decodeEntities`. */
const PLACEHOLDER = '\uFFFC';

/** One `[image]` of the text. */
export interface Picture {
  /** Null for a picture from another server, for example an animation: it is never fetched. */
  readonly id: string | null;
  readonly name: string;
  /** Where its `[image]` ends in the text, so that a shortened text can tell which ones it still shows. */
  readonly end: number;
}

export interface Rendered {
  readonly text: string;
  readonly pictures: readonly Picture[];
}

class MarkdownWriter {
  readonly pictures: Omit<Picture, 'end'>[] = [];
  private output = '';
  private dropping: string | null = null;
  private readonly links: string[] = [];

  text(raw: string): void {
    if (this.dropping) return;
    this.output += decodeEntities(raw);
  }

  tag(tag: Tag): void {
    if (this.dropping) {
      if (tag.closing && tag.name === this.dropping) this.dropping = null;
      return;
    }
    if (DROPPED_CONTENT.has(tag.name)) {
      if (!tag.closing) this.dropping = tag.name;
      return;
    }
    this.output += this.render(tag);
  }

  finish(): string {
    return this.output
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  private render(tag: Tag): string {
    const wrapper = WRAPPERS[tag.name];
    if (wrapper) return wrapper;
    if (BLOCKS.has(tag.name)) return '\n';
    switch (tag.name) {
      case 'br': return '\n';
      case 'hr': return '\n---\n';
      case 'li': return tag.closing ? '' : '\n- ';
      case 'td':
      case 'th': return tag.closing ? ' | ' : '';
      case 'blockquote': return tag.closing ? '\n' : '\n> ';
      case 'pre':
      case 'codeblock': return '\n```\n';
      case 'at': return tag.closing ? '' : '@';
      case 'img': return this.picture(tag);
      case 'emoji': return tag.closing ? '' : attribute(tag.source, 'alt');
      case 'a': return this.link(tag);
      default: return '';
    }
  }

  private picture(tag: Tag): string {
    this.pictures.push({ id: hostedPictureId(attribute(tag.source, 'src')), name: attribute(tag.source, 'alt') });
    return PLACEHOLDER;
  }

  private link(tag: Tag): string {
    if (!tag.closing) {
      this.links.push(safeLink(attribute(tag.source, 'href')));
      return '';
    }
    const address = this.links.pop();
    return address ? ` (${address})` : '';
  }
}

/** The text of a message, and its pictures in the order of their `[image]` places. */
export function htmlToMarkdown(html: string): Rendered {
  const writer = convert(html);
  // A "!" before a picture would turn its place into an image of markdown, too.
  const marked = defuseImages(stripHidden(writer.finish())).replaceAll(`!${PLACEHOLDER}`, `!\\${PLACEHOLDER}`);
  const between = marked.split(PLACEHOLDER);
  let end = 0;
  const pictures = writer.pictures.map((picture, index) => {
    end += (between[index] ?? '').length + IMAGE.length;
    return { ...picture, end };
  });
  return { text: marked.replaceAll(PLACEHOLDER, IMAGE), pictures };
}

function convert(html: string): MarkdownWriter {
  const writer = new MarkdownWriter();
  let position = 0;
  while (position < html.length) {
    const open = html.indexOf('<', position);
    if (open === -1) break;
    const close = html.indexOf('>', open);
    if (close === -1) break;
    writer.text(html.slice(position, open));
    const tag = parseTag(html.slice(open + 1, close));
    if (tag) writer.tag(tag);
    position = close + 1;
  }
  writer.text(html.slice(position));
  return writer;
}

/** Text for comparing two messages: no markup, one space between words. */
export function plainText(html: string): string {
  const spaced = html.replace(/<br[^>]*>|<\/(?:p|div)>/gi, ' ').replace(/<[^>]*>/g, '');
  return stripHidden(decodeEntities(spaced)).replace(/\s+/g, ' ').trim();
}

function parseTag(source: string): Tag | null {
  const match = /^(\/?)([a-z][a-z0-9]*)/i.exec(source);
  if (!match?.[2]) return null;
  return { name: match[2].toLowerCase(), closing: match[1] === '/', source };
}

function attribute(source: string, name: string): string {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(source);
  return decodeEntities(match?.[1] ?? match?.[2] ?? '');
}

function safeLink(address: string): string {
  const compact = address.replace(/\s+/g, '');
  return /^(https?:\/\/|mailto:)/i.test(compact) ? compact : '';
}
