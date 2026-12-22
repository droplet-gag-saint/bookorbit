import * as cheerio from 'cheerio';
import * as unzipper from 'unzipper';
import { XMLParser } from 'fast-xml-parser';

import { ChapterDocument, parseChapterDocument } from './position-converter.core';

// Kept apart from `EpubDomService` so a worker thread can read an EPUB without loading Nest or the database.

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
});

function toArray<T>(v: T | T[] | undefined | null): T[] {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

export function normalizeZipPath(path: string): string {
  const clean = (path ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = clean.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (resolved.length > 0) resolved.pop();
      continue;
    }
    resolved.push(part);
  }
  return resolved.join('/');
}

function resolveHref(href: string, basePath: string): string {
  if (!href || /^[a-z][a-z\d+.-]*:/i.test(href)) return href;
  const path = href.split('#')[0].split('?')[0];
  return path.startsWith('/') ? normalizeZipPath(path) : normalizeZipPath(basePath + path);
}

export function findInZip(files: unzipper.File[], path: string): unzipper.File | undefined {
  const entry = matchZipEntry(files, normalizeZipPath(path));
  if (entry || !path.includes('%')) return entry;
  // Manifest hrefs are URLs, so a chapter stored as `My Chapter.xhtml` is listed as `My%20Chapter.xhtml`.
  try {
    const decoded = decodeURIComponent(path);
    return decoded === path ? undefined : matchZipEntry(files, normalizeZipPath(decoded));
  } catch {
    return undefined;
  }
}

function matchZipEntry(files: unzipper.File[], clean: string): unzipper.File | undefined {
  const cleanLower = clean.toLowerCase();
  let ciMatch: unzipper.File | undefined;
  for (const file of files) {
    const fp = normalizeZipPath(file.path);
    if (fp === clean) return file;
    if (!ciMatch && fp.toLowerCase() === cleanLower) ciMatch = file;
  }
  return ciMatch;
}

export interface EpubSpine {
  hrefs: string[];
  /** Zip path of the EPUB 3 navigation document, or else the EPUB 2 NCX, when the package names one. */
  tocHref: string | null;
}

/** Parses container.xml + OPF from an opened zip and returns spine hrefs in order. */
export async function readEpubSpine(zip: unzipper.CentralDirectory, maxBytes = Number.POSITIVE_INFINITY): Promise<EpubSpine> {
  const containerEntry = findInZip(zip.files, 'META-INF/container.xml');
  if (!containerEntry) throw new Error('Missing META-INF/container.xml');
  const containerDoc = xmlParser.parse(await readZipEntry(containerEntry, maxBytes)) as Record<string, unknown>;
  const container = containerDoc['container'] as Record<string, unknown>;
  const rootfiles = (container?.rootfiles as Record<string, unknown>)?.rootfile;
  const rootfile: unknown = Array.isArray(rootfiles) ? rootfiles[0] : rootfiles;
  const opfPath = (rootfile as Record<string, string>)?.['@_full-path'];
  if (!opfPath) throw new Error('Cannot find OPF path');

  const rootPath = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opfEntry = findInZip(zip.files, opfPath);
  if (!opfEntry) throw new Error(`OPF not found: ${opfPath}`);
  const opfDoc = xmlParser.parse(await readZipEntry(opfEntry, maxBytes)) as Record<string, unknown>;
  const pkg = (opfDoc['package'] ?? opfDoc) as Record<string, unknown>;
  const manifestEl = pkg['manifest'] as Record<string, unknown> | undefined;
  const spineEl = pkg['spine'] as Record<string, unknown> | undefined;

  const manifestById = new Map<string, string>();
  let navHref: string | null = null;
  let ncxHref: string | null = null;
  for (const item of toArray(manifestEl?.item as Record<string, string>[])) {
    const id = item['@_id'];
    const relHref = item['@_href'];
    if (!id || !relHref) continue;
    const href = normalizeZipPath(resolveHref(relHref, rootPath));
    manifestById.set(id, href);
    if (!navHref && (item['@_properties'] ?? '').split(/\s+/).includes('nav')) navHref = href;
    if (!ncxHref && item['@_media-type'] === 'application/x-dtbncx+xml') ncxHref = href;
  }
  const spineToc = (spineEl as Record<string, string> | undefined)?.['@_toc'];

  const hrefs: string[] = [];
  for (const itemref of toArray(spineEl?.itemref as Record<string, string>[])) {
    const href = manifestById.get(itemref['@_idref']);
    if (href != null) hrefs.push(href);
  }
  return { hrefs, tocHref: navHref ?? (spineToc ? manifestById.get(spineToc) : undefined) ?? ncxHref };
}

/** A contents entry that points into a document: at the element with the id `fragment`, or at its start. */
export interface TocLabel {
  label: string;
  fragment: string | null;
}

function fragmentOf(href: string): string | null {
  const at = href.indexOf('#');
  const raw = at < 0 ? '' : href.slice(at + 1);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** The contents entries that point into each document, by zip path, in contents order. */
export async function readEpubTocLabels(
  zip: unzipper.CentralDirectory,
  tocHref: string,
  maxBytes = Number.POSITIVE_INFINITY,
): Promise<Map<string, TocLabel[]>> {
  const labels = new Map<string, TocLabel[]>();
  const entry = findInZip(zip.files, tocHref);
  if (!entry) return labels;
  const $ = cheerio.load((await readZipEntry(entry, maxBytes)).toString('utf-8'), { xml: true });
  const base = tocHref.includes('/') ? tocHref.slice(0, tocHref.lastIndexOf('/') + 1) : '';
  const add = (href: string | undefined, text: string): void => {
    const label = text.replace(/\s+/g, ' ').trim();
    if (!href || !label) return;
    const path = resolveHref(href, base);
    if (!path) return;
    const list = labels.get(path) ?? [];
    list.push({ label, fragment: fragmentOf(href) });
    labels.set(path, list);
  };
  const navPoints = $('navPoint');
  if (navPoints.length > 0) {
    navPoints.each((_index, point) => add($(point).children('content').attr('src'), $(point).children('navLabel').text()));
    return labels;
  }
  const navs = $('nav');
  const toc = navs.filter((_index, nav) => ($(nav).attr('epub:type') ?? '').split(/\s+/).includes('toc')).first();
  (toc.length > 0 ? toc : navs.first()).find('a[href]').each((_index, link) => add($(link).attr('href'), $(link).text()));
  return labels;
}

/** The zip paths `META-INF/encryption.xml` lists: obfuscated fonts, and the text of a copy-protected book. */
export async function readEncryptedPaths(zip: unzipper.CentralDirectory, maxBytes = Number.POSITIVE_INFINITY): Promise<Set<string>> {
  const entry = findInZip(zip.files, 'META-INF/encryption.xml');
  if (!entry) return new Set();
  const $ = cheerio.load((await readZipEntry(entry, maxBytes)).toString('utf-8'), { xml: true });
  const uris = $('*')
    .filter((_index, element) => /(?:^|:)CipherReference$/.test((element as unknown as { name?: string }).name ?? ''))
    .map((_index, element) => $(element).attr('URI') ?? '')
    .get();
  return new Set(uris.flatMap((uri) => (uri ? [normalizeZipPath(findInZip(zip.files, uri)?.path ?? uri)] : [])));
}

/** Thrown when a zip entry unpacks to more than it may, whatever size the zip directory declares. */
export class ZipEntryTooLarge extends Error {}

/** One entry's bytes, giving up as soon as it unpacks past `maxBytes`. */
export async function readZipEntry(entry: unzipper.File, maxBytes = Number.POSITIVE_INFINITY): Promise<Buffer> {
  if (maxBytes === Number.POSITIVE_INFINITY) return await entry.buffer();
  if (entry.uncompressedSize > maxBytes) throw new ZipEntryTooLarge(`an entry unpacks to ${entry.uncompressedSize} bytes`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of entry.stream() as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) throw new ZipEntryTooLarge(`an entry unpacks to more than ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function loadChapterFromZip(
  zip: unzipper.CentralDirectory,
  href: string,
  canonicalKepub = false,
  maxBytes = Number.POSITIVE_INFINITY,
): Promise<ChapterDocument | null> {
  const entry = findInZip(zip.files, href);
  if (!entry) return null;
  const xhtml = (await readZipEntry(entry, maxBytes)).toString('utf-8');
  return parseChapterDocument(xhtml, canonicalKepub);
}
