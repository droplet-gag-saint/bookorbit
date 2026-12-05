export interface SnippetPart {
  text: string
  mark: boolean
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>' }

function unescape(text: string): string {
  return text.replace(/&(?:amp|lt|gt);/g, (entity) => ENTITIES[entity] ?? entity)
}

/**
 * Splits a search snippet into plain and highlighted runs, for rendering as text rather than HTML.
 * The server escapes `&`, `<` and `>` in the book's text and adds nothing but `<mark>` tags, so
 * those tags and those three entities are all there is to undo.
 */
export function parseSnippet(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = []
  const pattern = /<mark>([\s\S]*?)<\/mark>/g
  let at = 0
  for (const match of snippet.matchAll(pattern)) {
    if (match.index > at) parts.push({ text: unescape(snippet.slice(at, match.index)), mark: false })
    parts.push({ text: unescape(match[1] ?? ''), mark: true })
    at = match.index + match[0].length
  }
  if (at < snippet.length) parts.push({ text: unescape(snippet.slice(at)), mark: false })
  return parts
}
