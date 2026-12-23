/**
 * BUH-02.51.00: an HTML-only email reply is read without an HTML parser. The mail library's own
 * HTML-to-text (htmlparser2 → domutils, advisories GHSA-42h4-gpjh-8xhf and others: deeply nested
 * markup stalls or overflows it) is switched off, so a stranger's email never reaches it.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { tempDataDir } from './helpers.mjs';

tempDataDir();
const { plainFromHtml, newText } = await import('@/lib/server/chatMail');

test('the words of an HTML email: tags dropped, lines kept, entities read, scripts and styles left out', () => {
  const html = '<html><head><title>x</title><style>p{color:red}</style></head><body><p>Yes, we deliver to Al&nbsp;Ain &amp; Dubai &#x2705;</p><script>alert(1)</script><div>Tomorrow<br>before 5&#32;pm</div><blockquote>On Wed, Owner wrote: old</blockquote></body></html>';
  assert.equal(plainFromHtml(html), 'Yes, we deliver to Al Ain & Dubai ✅\n\nTomorrow\nbefore 5 pm\n\nOn Wed, Owner wrote: old');
  assert.equal(plainFromHtml('plain <b>bold</b> &lt;not a tag&gt; &bogus; &#0; &#xD800;'), 'plain bold <not a tag> &bogus;');
  assert.equal(plainFromHtml('<script>never closed'), '');
  assert.equal(plainFromHtml('a < b'), 'a');
  assert.equal(newText(plainFromHtml('<div>Sure</div><div>On Wed, 3 Dec 2026, Shop wrote:</div><div>old</div>')), 'Sure');
});

test('markup nested a million deep is read at once, and the result is capped', () => {
  const deep = `${'<div>'.repeat(1_000_000)}hello${'</div>'.repeat(1_000_000)}`;
  const t0 = Date.now();
  const out = plainFromHtml(deep);
  assert.ok(Date.now() - t0 < 2000, 'one pass');
  assert.ok(out.length <= 100_000);
  assert.ok(plainFromHtml('x'.repeat(500_000)).length <= 100_000);
});

test('an HTML-only email through the mail library: its HTML-to-text is off, the shop reads the words itself', async () => {
  const { simpleParser } = await import('mailparser');
  const raw = 'From: Buyer <buyer@example.com>\nTo: shop@shop.ae\nSubject: Re: [Chat #abc] hi\nMIME-Version: 1.0\nContent-Type: text/html; charset=utf-8\n\n<p>Is the <b>king</b> size in stock?</p>\n';
  const parsed = await simpleParser(Buffer.from(raw), { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
  assert.ok(!parsed.text, 'the library made no text from the HTML');
  assert.equal(plainFromHtml(String(parsed.html)), 'Is the king size in stock?');
  // The shop asks for exactly that.
  const src = fs.readFileSync('src/lib/server/chatMail.ts', 'utf8');
  assert.match(src, /simpleParser\(msg\.source, \{ skipHtmlToText: true,/);
  assert.doesNotMatch(src, /skipHtmlToText: false/);
});
