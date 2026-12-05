import type { ChapterDocument } from '../../position-converter/position-converter.core';
import type { CfiNode } from '../../position-converter/cfi.utils';
import { countWords, type TextSpan } from './passages';

const BLOCKS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'caption',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'td',
  'th',
  'tr',
  'ul',
]);
const HEADING = /^h[1-6]$/;
/** Longer than this, a heading is more likely a styled paragraph than a chapter title. */
const TITLE_MAX_LENGTH = 120;
/** A section whose text is mostly link text is a table of contents or an index of links. */
const LINK_SHARE_FOR_CONTENTS = 0.6;
const CONTENTS_MIN_WORDS = 20;

export interface ChapterBlocks {
  /** The section's collapsed text: whitespace runs as one space, a space between blocks. */
  text: string;
  blocks: TextSpan[];
  /** The section is a table of contents, or something else made of links. */
  contents: boolean;
  /** The last chapter title in force at the section's end. */
  chapterAtEnd: string | null;
  /** Code point index of each UTF-16 offset into `text`, for CFIs. */
  codePointAt(utf16: number): number;
}

function tagOf(node: CfiNode | null | undefined): string {
  return (node?.name ?? '').toLowerCase();
}

function nearestBlock(node: CfiNode): CfiNode {
  let current: CfiNode | null | undefined = node;
  while (current && !BLOCKS.has(tagOf(current))) current = current.parent;
  return current ?? node;
}

function insideLink(node: CfiNode, block: CfiNode): boolean {
  for (let current: CfiNode | null | undefined = node; current && current !== block; current = current.parent) {
    // Anchors without an href only name a place, and some books wrap whole chapters in them.
    if (tagOf(current) === 'a' && current.attribs?.href) return true;
  }
  return false;
}

/**
 * A chapter document's text cut at its block elements (paragraphs, headings, list items), with the
 * chapter title each block falls under: the contents label pointing into the section when there is
 * one, else its headings, else `chapter` carried on from the section before.
 */
export function chapterBlocks(doc: ChapterDocument, chapter: string | null, tocTitle: string | null = null): ChapterBlocks {
  const text = doc.index.collapsed;
  const utf16ByCp: number[] = [];
  for (let offset = 0; offset < text.length;) {
    utf16ByCp.push(offset);
    offset += String.fromCodePoint(text.codePointAt(offset) ?? 32).length;
  }
  utf16ByCp.push(text.length);
  const cpByUtf16 = new Int32Array(text.length + 1);
  for (let cp = 0; cp < utf16ByCp.length - 1; cp++) {
    for (let offset = utf16ByCp[cp]; offset < utf16ByCp[cp + 1]; offset++) cpByUtf16[offset] = cp;
  }
  cpByUtf16[text.length] = utf16ByCp.length - 1;

  const starts: Array<{ start: number; heading: boolean }> = [];
  let current: CfiNode | null = null;
  let linkChars = 0;
  for (const run of doc.index.runs) {
    if (run.collapsedLength === 0) continue;
    const block = nearestBlock(run.parent);
    const start = utf16ByCp[run.collapsedStart];
    const end = utf16ByCp[run.collapsedStart + run.collapsedLength];
    if (insideLink(run.parent, block)) linkChars += text.slice(start, end).trim().length;
    if (block === current) continue;
    current = block;
    starts.push({ start, heading: HEADING.test(tagOf(block)) });
  }

  const blocks: TextSpan[] = [];
  let title = tocTitle ?? chapter;
  let afterHeading = false;
  for (const [i, { start, heading }] of starts.entries()) {
    let end = i + 1 < starts.length ? starts[i + 1].start : text.length;
    while (end > start && text[end - 1] === ' ') end--;
    if (end <= start) continue;
    const words = countWords(text, start, end);
    if (!heading) {
      afterHeading = false;
      blocks.push({ start, end, words, chapter: title });
      continue;
    }
    const previous = blocks[blocks.length - 1];
    // Headings one after another (`<h2>Chapter 3</h2><h2>The Sea</h2>`) are one title.
    const extend = afterHeading && previous !== undefined;
    const block = extend ? previous : { start, end, words: 0, chapter: title };
    if (!extend) blocks.push(block);
    block.end = end;
    block.words += words;
    const label = text.slice(block.start, block.end);
    if (tocTitle === null && label.length <= TITLE_MAX_LENGTH) title = label;
    block.chapter = title;
    afterHeading = true;
  }

  const totalChars = text.replace(/ /g, '').length;
  const words = blocks.reduce((total, block) => total + block.words, 0);
  return {
    text,
    blocks,
    contents: words >= CONTENTS_MIN_WORDS && totalChars > 0 && linkChars / totalChars >= LINK_SHARE_FOR_CONTENTS,
    chapterAtEnd: title,
    codePointAt: (utf16) => cpByUtf16[Math.max(0, Math.min(utf16, text.length))],
  };
}
