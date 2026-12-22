// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { describe, expect, it } from 'vitest';

import { composeMessage, mentionReferences } from '../../src/content/compose.js';
import { htmlToMarkdown, plainText } from '../../src/content/html.js';
import { cleanLabel } from '../../src/content/sanitize.js';

describe('htmlToMarkdown', () => {
  it.each([
    ['paragraphs and breaks', '<p>one</p><p>two<br>three</p>', 'one\n\ntwo\nthree'],
    ['emphasis', '<b>b</b> <em>i</em> <s>s</s> <code>c</code>', '**b** _i_ ~~s~~ `c`'],
    ['lists', '<ul><li>one</li><li>two</li></ul>', '- one\n- two'],
    ['tables', '<table><tr><td>a</td><td>b</td></tr></table>', 'a | b |'],
    ['quotes and rules', '<blockquote>q</blockquote><hr>x', '> q\n\n---\nx'],
    ['code blocks', '<codeblock>let a;</codeblock>', '```\nlet a;\n```'],
    ['emoji', 'ok <emoji alt="👍" id="like"></emoji>', 'ok 👍'],
    ['links', "<a href='https://a.example/?x=1&amp;y=2'>text</a>", 'text (https://a.example/?x=1&y=2)'],
    ['entities', '&lt;b&gt; &#65;&#x42; &unknown; &nbsp;', '<b> AB &unknown;'],
    ['a comparison that is not markup', '1 < 2', '1 < 2'],
  ])('renders %s', (_name, html, expected) => {
    expect(htmlToMarkdown(html).text).toBe(expected);
  });
});

describe('composeMessage', () => {
  it('escapes names and text, so that nothing in them becomes markup', () => {
    const targets = new Map([['a@b.example', { id: 'x', name: '<img src=x>' }]]);
    const { body } = composeMessage('<at id="0">x</at> & @{a@b.example}\r\nend', targets);
    expect(body.content).toBe('&lt;at id=&quot;0&quot;&gt;x&lt;/at&gt; &amp; <at id="0">&lt;img src=x&gt;</at><br>end');
  });

  it('names each mentioned person once', () => {
    expect(mentionReferences('@{ a } @{b} @{a}')).toEqual(['a', 'b']);
  });

  it('refuses a mention without a person', () => {
    expect(() => composeMessage('@{a}', new Map())).toThrow('Nothing was sent');
  });
});

it('plainText compares what was sent with what Microsoft stored', () => {
  expect(plainText('a &lt;b&gt;<br>c')).toBe(plainText('<div><p>a &lt;b&gt;<br/>\n c</p></div>'));
});

it('cleanLabel keeps a label on one bounded line', () => {
  expect(cleanLabel('a\n\tb\u2028c')).toBe('a b c');
  expect(cleanLabel('x'.repeat(300))).toHaveLength(201);
  expect(cleanLabel(null)).toBe('');
});
