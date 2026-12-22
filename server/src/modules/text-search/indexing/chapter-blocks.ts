import type { TocLabel } from '../../position-converter/epub-zip';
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

/** Where in the collapsed text, in code points, each of the wanted ids is: the first text in or after its element. */
function fragmentStarts(doc: ChapterDocument, wanted: ReadonlySet<string>): Map<string, number> {
  const runStarts = new Map<CfiNode, number>();
  for (const run of doc.index.runs) {
    if (run.collapsedLength > 0) for (const { node } of run.parts) runStarts.set(node, run.collapsedStart);
  }
  const starts = new Map<string, number>();
  let waiting: string[] = [];
  const stack: CfiNode[] = [doc.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const start = runStarts.get(node);
    if (start !== undefined) {
      for (const id of waiting) starts.set(id, start);
      waiting = [];
    }
    for (const id of new Set([node.attribs?.id, tagOf(node) === 'a' ? node.attribs?.name : undefined])) {
      if (id && wanted.has(id) && !starts.has(id) && !waiting.includes(id)) waiting.push(id);
    }
    for (let i = (node.children?.length ?? 0) - 1; i >= 0; i--) stack.push(node.children![i]);
  }
  return starts;
}

interface SectionTitles {
  /** The title in force where the section starts. */
  first: string | null;
  /** Titles that take over further in, by code point offset, in order. */
  later: Array<{ at: number; label: string }>;
  /** The section's own headings name its chapters, because the contents entries do not place them. */
  headings: boolean;
}

/**
 * What names a section's chapters. One contents entry names the whole section. Several, as when a book
 * keeps all its chapters in one document, each count from the element they point at; when none of those
 * can be found the headings decide, and without headings the first entry does.
 */
function sectionTitles(doc: ChapterDocument, chapter: string | null, labels: readonly TocLabel[], hasHeadings: boolean): SectionTitles {
  if (labels.length === 0) return { first: chapter, later: [], headings: true };
  if (new Set(labels.map(({ label }) => label)).size === 1) return { first: labels[0].label, later: [], headings: false };
  const starts = fragmentStarts(doc, new Set(labels.flatMap(({ fragment }) => (fragment ? [fragment] : []))));
  const later = labels
    .flatMap(({ label, fragment }) => {
      const at = fragment === null ? undefined : starts.get(fragment);
      return at === undefined ? [] : [{ at, label }];
    })
    .sort((a, b) => a.at - b.at);
  const whole = labels.find(({ fragment }) => fragment === null)?.label;
  if (later.length > 0) return { first: whole ?? chapter, later, headings: false };
  return hasHeadings ? { first: chapter, later: [], headings: true } : { first: labels[0].label, later: [], headings: false };
}

/**
 * A chapter document's text cut at its block elements (paragraphs, headings, list items), with the
 * chapter title each block falls under: from the contents entries pointing into the section when
 * there are any, else its headings, else `chapter` carried on from the section before.
 */
export function chapterBlocks(doc: ChapterDocument, chapter: string | null, labels: readonly TocLabel[] = []): ChapterBlocks {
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
  const titles = sectionTitles(
    doc,
    chapter,
    labels,
    starts.some(({ heading }) => heading),
  );
  let title = titles.first;
  let nextTitle = 0;
  let afterHeading = false;
  for (const [i, { start, heading }] of starts.entries()) {
    let end = i + 1 < starts.length ? starts[i + 1].start : text.length;
    while (end > start && text[end - 1] === ' ') end--;
    if (end <= start) continue;
    const words = countWords(text, start, end);
    while (nextTitle < titles.later.length && utf16ByCp[titles.later[nextTitle].at] < end) title = titles.later[nextTitle++].label;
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
    if (titles.headings && label.length <= TITLE_MAX_LENGTH) title = label;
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
