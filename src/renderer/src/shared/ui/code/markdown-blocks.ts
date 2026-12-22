// Pure, linear-time streaming Markdown block splitter.
// Partitions raw Markdown into completed top-level blocks plus the trailing open block so streaming
// renders can memoize settled blocks and re-parse only the active tail.

const CODE_TAB = 9
const CODE_LF = 10
const CODE_CR = 13
const CODE_SPACE = 32
const CODE_HASH = 35
const CODE_PAREN_CLOSE = 41
const CODE_STAR = 42
const CODE_PLUS = 43
const CODE_MINUS = 45
const CODE_DOT = 46
const CODE_ZERO = 48
const CODE_NINE = 57
const CODE_COLON = 58
const CODE_LT = 60
const CODE_EQ = 61
const CODE_GT = 62
const CODE_BRACKET_OPEN = 91
const CODE_BACKSLASH = 92
const CODE_BRACKET_CLOSE = 93
const CODE_UNDERSCORE = 95
const CODE_BACKTICK = 96
const CODE_TILDE = 126

const HTML_BLOCK_TYPE_6_TAGS = new Set([
  'address',
  'article',
  'aside',
  'base',
  'basefont',
  'blockquote',
  'body',
  'caption',
  'center',
  'col',
  'colgroup',
  'dd',
  'details',
  'dialog',
  'dir',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'frame',
  'frameset',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'head',
  'header',
  'hr',
  'html',
  'iframe',
  'legend',
  'li',
  'link',
  'main',
  'menu',
  'menuitem',
  'nav',
  'noframes',
  'ol',
  'optgroup',
  'option',
  'p',
  'param',
  'search',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'title',
  'tr',
  'track',
  'ul'
])

const HTML_TYPE_1_END = /<\/(?:pre|script|style|textarea)>/i
const HTML_TYPE_7_OPEN =
  /^<[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][A-Za-z0-9_.:-]*(?:[ \t]*=[ \t]*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*[ \t]*\/?>[ \t]*$/
const HTML_TYPE_7_CLOSE = /^<\/[A-Za-z][A-Za-z0-9-]*[ \t]*>[ \t]*$/

type HtmlEndKind = 1 | 2 | 3 | 4 | 5 | 6

type BlockState =
  | { kind: 'none' }
  | {
      kind: 'paragraph'
      start: number
      lastEnd: number
      lastLineStart: number
      lastContentEnd: number
      hasTableDelimiter: boolean
    }
  | { kind: 'fence'; start: number; char: number; length: number }
  | { kind: 'indented'; start: number; lastEnd: number }
  | { kind: 'blockquote'; start: number; lastEnd: number; sawLazy: boolean }
  | {
      kind: 'list'
      start: number
      lastEnd: number
      ordered: boolean
      marker: number
      contentIndent: number
      seenBlank: boolean
      sawLazy: boolean
    }
  | { kind: 'html'; start: number; lastEnd: number; endKind: HtmlEndKind }

interface ListMarker {
  ordered: boolean
  marker: number
  contentIndent: number
  isEmpty: boolean
  isStartOne: boolean
}

function isSpaceOrTab(code: number): boolean {
  return code === CODE_SPACE || code === CODE_TAB
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isDigit(code: number): boolean {
  return code >= CODE_ZERO && code <= CODE_NINE
}

function measureIndent(
  text: string,
  start: number,
  end: number,
  initialColumn = 0
): { indent: number; firstNonSpace: number } {
  let col = initialColumn
  let i = start
  while (i < end) {
    const ch = text.charCodeAt(i)
    if (ch === CODE_SPACE) {
      col += 1
      i += 1
    } else if (ch === CODE_TAB) {
      col += 4 - (col % 4)
      i += 1
    } else {
      break
    }
  }
  return { indent: col - initialColumn, firstNonSpace: i }
}

function hasNonBlank(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const ch = text.charCodeAt(i)
    if (ch !== CODE_SPACE && ch !== CODE_TAB && ch !== CODE_LF && ch !== CODE_CR) return true
  }
  return false
}

function parseFenceOpen(
  text: string,
  firstNonSpace: number,
  contentEnd: number,
  indent: number
): { char: number; length: number } | null {
  if (indent > 3 || firstNonSpace >= contentEnd) return null
  const ch = text.charCodeAt(firstNonSpace)
  if (ch !== CODE_BACKTICK && ch !== CODE_TILDE) return null

  let i = firstNonSpace
  while (i < contentEnd && text.charCodeAt(i) === ch) i += 1
  const length = i - firstNonSpace
  if (length < 3) return null

  if (ch === CODE_BACKTICK) {
    for (let j = i; j < contentEnd; j++) {
      if (text.charCodeAt(j) === CODE_BACKTICK) return null
    }
  }
  return { char: ch, length }
}

function isFenceClose(
  text: string,
  firstNonSpace: number,
  contentEnd: number,
  indent: number,
  fenceChar: number,
  fenceLength: number
): boolean {
  if (indent > 3 || firstNonSpace >= contentEnd) return false
  let i = firstNonSpace
  while (i < contentEnd && text.charCodeAt(i) === fenceChar) i += 1
  if (i - firstNonSpace < fenceLength) return false
  while (i < contentEnd) {
    if (!isSpaceOrTab(text.charCodeAt(i))) return false
    i += 1
  }
  return true
}

function isAtxHeading(
  text: string,
  firstNonSpace: number,
  contentEnd: number,
  indent: number
): boolean {
  if (indent > 3 || firstNonSpace >= contentEnd) return false
  let i = firstNonSpace
  while (i < contentEnd && text.charCodeAt(i) === CODE_HASH) i += 1
  const count = i - firstNonSpace
  if (count < 1 || count > 6) return false
  return i === contentEnd || isSpaceOrTab(text.charCodeAt(i))
}

function isThematicBreak(
  text: string,
  firstNonSpace: number,
  contentEnd: number,
  indent: number
): boolean {
  if (indent > 3 || firstNonSpace >= contentEnd) return false
  const ch = text.charCodeAt(firstNonSpace)
  if (ch !== CODE_MINUS && ch !== CODE_STAR && ch !== CODE_UNDERSCORE) return false
  let count = 0
  for (let i = firstNonSpace; i < contentEnd; i++) {
    const c = text.charCodeAt(i)
    if (c === ch) {
      count += 1
    } else if (!isSpaceOrTab(c)) {
      return false
    }
  }
  return count >= 3
}

function isSetextUnderline(
  text: string,
  firstNonSpace: number,
  contentEnd: number,
  indent: number
): boolean {
  if (indent > 3 || firstNonSpace >= contentEnd) return false
  const ch = text.charCodeAt(firstNonSpace)
  if (ch !== CODE_EQ && ch !== CODE_MINUS) return false
  let i = firstNonSpace
  while (i < contentEnd && text.charCodeAt(i) === ch) i += 1
  while (i < contentEnd) {
    if (!isSpaceOrTab(text.charCodeAt(i))) return false
    i += 1
  }
  return true
}

function countTableDelimiterCells(
  text: string,
  firstNonSpace: number,
  contentEnd: number,
  indent: number
): number {
  if (indent > 3 || firstNonSpace >= contentEnd) return 0
  let end = contentEnd
  while (end > firstNonSpace && isSpaceOrTab(text.charCodeAt(end - 1))) end -= 1

  let i = firstNonSpace
  let hasPipe = false
  let hasColon = false
  if (i < end && text.charCodeAt(i) === 124 /* '|' */) {
    hasPipe = true
    i += 1
  }
  if (end > i && text.charCodeAt(end - 1) === 124 /* '|' */) {
    hasPipe = true
    end -= 1
  }
  if (i >= end) return 0

  let cellCount = 0
  while (i <= end) {
    while (i < end && isSpaceOrTab(text.charCodeAt(i))) i += 1
    if (i < end && text.charCodeAt(i) === CODE_COLON) {
      hasColon = true
      i += 1
    }
    const dashStart = i
    while (i < end && text.charCodeAt(i) === CODE_MINUS) i += 1
    if (i === dashStart) return 0
    if (i < end && text.charCodeAt(i) === CODE_COLON) {
      hasColon = true
      i += 1
    }
    while (i < end && isSpaceOrTab(text.charCodeAt(i))) i += 1
    cellCount += 1
    if (i === end) break
    if (text.charCodeAt(i) !== 124 /* '|' */) return 0
    hasPipe = true
    i += 1
  }
  return cellCount > 0 && (hasPipe || hasColon) ? cellCount : 0
}

function countTableRowCells(text: string, lineStart: number, contentEnd: number): number {
  let start = lineStart
  while (start < contentEnd && isSpaceOrTab(text.charCodeAt(start))) start += 1
  let end = contentEnd
  while (end > start && isSpaceOrTab(text.charCodeAt(end - 1))) end -= 1
  if (start >= end) return 0

  if (text.charCodeAt(start) === 124 /* '|' */) start += 1
  if (end > start && text.charCodeAt(end - 1) === 124 /* '|' */) {
    // Only strip a trailing pipe when it is not escaped by an odd number of backslashes.
    let backslashes = 0
    for (let k = end - 2; k >= start && text.charCodeAt(k) === CODE_BACKSLASH; k--) {
      backslashes += 1
    }
    if (backslashes % 2 === 0) end -= 1
  }

  let cells = 1
  for (let i = start; i < end; i++) {
    const c = text.charCodeAt(i)
    if (c === CODE_BACKSLASH) {
      i += 1
    } else if (c === 124 /* '|' */) {
      cells += 1
    }
  }
  return cells
}

function parseListMarker(
  text: string,
  firstNonSpace: number,
  contentEnd: number,
  indent: number
): ListMarker | null {
  if (indent > 3 || firstNonSpace >= contentEnd) return null
  if (isThematicBreak(text, firstNonSpace, contentEnd, indent)) return null

  const ch = text.charCodeAt(firstNonSpace)
  let ordered = false
  let marker = ch
  let afterMarker: number
  let isStartOne = false

  if (ch === CODE_MINUS || ch === CODE_STAR || ch === CODE_PLUS) {
    afterMarker = firstNonSpace + 1
  } else if (isDigit(ch)) {
    let i = firstNonSpace
    let value = 0
    while (i < contentEnd && isDigit(text.charCodeAt(i)) && i - firstNonSpace < 9) {
      value = value * 10 + (text.charCodeAt(i) - CODE_ZERO)
      i += 1
    }
    if (i >= contentEnd) return null
    const delim = text.charCodeAt(i)
    if (delim !== CODE_DOT && delim !== CODE_PAREN_CLOSE) return null
    ordered = true
    marker = delim
    afterMarker = i + 1
    isStartOne = value === 1
  } else {
    return null
  }

  if (afterMarker < contentEnd && !isSpaceOrTab(text.charCodeAt(afterMarker))) return null

  const markerWidth = afterMarker - firstNonSpace
  const afterIndent = measureIndent(text, afterMarker, contentEnd, indent + markerWidth)
  const isEmpty = afterIndent.firstNonSpace >= contentEnd
  const padding = isEmpty || afterIndent.indent >= 5 ? 1 : afterIndent.indent
  return {
    ordered,
    marker,
    contentIndent: indent + markerWidth + padding,
    isEmpty,
    isStartOne
  }
}

function detectHtmlBlock(
  text: string,
  firstNonSpace: number,
  contentEnd: number,
  indent: number,
  allowType7 = false
): HtmlEndKind | null {
  if (indent > 3 || firstNonSpace >= contentEnd || text.charCodeAt(firstNonSpace) !== CODE_LT) {
    return null
  }
  const rest = text.slice(firstNonSpace, contentEnd)
  if (rest.startsWith('<!--')) return 2
  if (rest.startsWith('<?')) return 3
  if (rest.startsWith('<![CDATA[')) return 5
  if (rest.length >= 3 && rest.startsWith('<!') && isAsciiLetter(rest.charCodeAt(2))) return 4

  let i = 1
  const closing = i < rest.length && rest.charCodeAt(i) === 47 /* '/' */
  if (closing) i += 1
  const nameStart = i
  while (i < rest.length && (isAsciiLetter(rest.charCodeAt(i)) || isDigit(rest.charCodeAt(i)))) {
    i += 1
  }
  if (i === nameStart) return null

  const tag = rest.slice(nameStart, i).toLowerCase()
  const boundary =
    i === rest.length ||
    isSpaceOrTab(rest.charCodeAt(i)) ||
    rest.charCodeAt(i) === CODE_GT ||
    (rest.charCodeAt(i) === 47 && i + 1 < rest.length && rest.charCodeAt(i + 1) === CODE_GT)

  if (!closing && (tag === 'pre' || tag === 'script' || tag === 'style' || tag === 'textarea')) {
    if (i === rest.length || isSpaceOrTab(rest.charCodeAt(i)) || rest.charCodeAt(i) === CODE_GT) {
      return 1
    }
  }
  if (boundary && HTML_BLOCK_TYPE_6_TAGS.has(tag)) return 6
  if (allowType7 && (HTML_TYPE_7_OPEN.test(rest) || HTML_TYPE_7_CLOSE.test(rest))) return 6
  return null
}

function matchesHtmlEnd(
  text: string,
  lineStart: number,
  contentEnd: number,
  endKind: HtmlEndKind
): boolean {
  const line = text.slice(lineStart, contentEnd)
  switch (endKind) {
    case 1:
      return HTML_TYPE_1_END.test(line)
    case 2:
      return line.includes('-->')
    case 3:
      return line.includes('?>')
    case 4:
      return line.includes('>')
    case 5:
      return line.includes(']]>')
    case 6:
      return false
  }
}

// Strips optional leading blockquote (`>`) and list marker prefixes so link/footnote definitions
// nested inside container blocks (including multi-digit or nested lists) still trigger fallback.
function stripContainerPrefixes(
  text: string,
  lineStart: number,
  contentEnd: number,
  allowIndented: boolean
): number {
  let i = lineStart
  for (;;) {
    const { indent, firstNonSpace } = measureIndent(text, i, contentEnd)
    if (firstNonSpace >= contentEnd) return -1
    if (indent > 3 && !allowIndented) return -1
    const ch = text.charCodeAt(firstNonSpace)
    if (ch === CODE_GT) {
      i = firstNonSpace + 1
      if (i < contentEnd && isSpaceOrTab(text.charCodeAt(i))) i += 1
      continue
    }
    const listMarker = parseListMarker(text, firstNonSpace, contentEnd, allowIndented ? 0 : indent)
    if (listMarker && !listMarker.isEmpty) {
      let next = firstNonSpace + 1
      if (listMarker.ordered) {
        while (next < contentEnd && isDigit(text.charCodeAt(next))) next += 1
        next += 1
      }
      while (next < contentEnd && isSpaceOrTab(text.charCodeAt(next))) next += 1
      i = next
      continue
    }
    return firstNonSpace
  }
}

// Detects CommonMark link reference definitions (`[label]: url`) and GFM footnote definitions
// (`[^id]: text`), including inside blockquotes or list items, outside fenced/indented code.
function isLinkReferenceDefLine(
  text: string,
  lineStart: number,
  contentEnd: number,
  allowIndented: boolean
): boolean {
  const i = stripContainerPrefixes(text, lineStart, contentEnd, allowIndented)
  if (i < 0 || i >= contentEnd || text.charCodeAt(i) !== CODE_BRACKET_OPEN) return false
  let hasContent = false
  for (let j = i + 1; j < contentEnd; j++) {
    const c = text.charCodeAt(j)
    if (c === CODE_BACKSLASH) {
      hasContent = true
      j += 1
      continue
    }
    if (c === CODE_BRACKET_OPEN) return false
    if (c === CODE_BRACKET_CLOSE) {
      return hasContent && j + 1 < contentEnd && text.charCodeAt(j + 1) === CODE_COLON
    }
    if (!isSpaceOrTab(c)) hasContent = true
  }
  return false
}

function lineHasUnclosedLeadingBracket(
  text: string,
  lineStart: number,
  contentEnd: number,
  allowIndented: boolean
): boolean {
  const i = stripContainerPrefixes(text, lineStart, contentEnd, allowIndented)
  if (i < 0 || i >= contentEnd || text.charCodeAt(i) !== CODE_BRACKET_OPEN) return false
  for (let j = i + 1; j < contentEnd; j++) {
    const c = text.charCodeAt(j)
    if (c === CODE_BACKSLASH) {
      j += 1
      continue
    }
    if (c === CODE_BRACKET_CLOSE || c === CODE_BRACKET_OPEN) return false
  }
  return true
}

function lineClosesMultilineLinkRefDef(
  text: string,
  lineStart: number,
  contentEnd: number,
  allowIndented: boolean
): 'closed-def' | 'closed-other' | 'open' {
  const start = stripContainerPrefixes(text, lineStart, contentEnd, allowIndented)
  if (start < 0) return 'closed-other'
  for (let j = start; j < contentEnd; j++) {
    const c = text.charCodeAt(j)
    if (c === CODE_BACKSLASH) {
      j += 1
      continue
    }
    if (c === CODE_BRACKET_OPEN) return 'closed-other'
    if (c === CODE_BRACKET_CLOSE) {
      return j + 1 < contentEnd && text.charCodeAt(j + 1) === CODE_COLON
        ? 'closed-def'
        : 'closed-other'
    }
  }
  return 'open'
}

function canPartialLineContinueList(
  text: string,
  firstNonSpace: number,
  contentEnd: number,
  indent: number,
  state: Extract<BlockState, { kind: 'list' }>
): boolean {
  if (indent >= state.contentIndent) return true
  if (indent > 3) return false
  const ch = text.charCodeAt(firstNonSpace)
  if (!state.ordered) {
    if (ch !== state.marker) return false
    if (firstNonSpace + 1 === contentEnd) return true
    return isSpaceOrTab(text.charCodeAt(firstNonSpace + 1))
  }
  let i = firstNonSpace
  while (i < contentEnd && isDigit(text.charCodeAt(i)) && i - firstNonSpace < 9) i += 1
  if (i === firstNonSpace) return false
  if (i === contentEnd) return true
  if (text.charCodeAt(i) !== state.marker) return false
  if (i + 1 === contentEnd) return true
  return isSpaceOrTab(text.charCodeAt(i + 1))
}

/**
 * Splits streaming Markdown into stable top-level blocks plus the trailing open block.
 *
 * Returns a single-element `[markdown]` fallback whenever a link reference definition or GFM
 * footnote definition is present outside code blocks so cross-block references never break.
 */
export function splitStreamingMarkdownBlocks(markdown: string): string[] {
  const len = markdown.length
  if (len === 0) return []

  const blocks: string[] = []
  let state: BlockState = { kind: 'none' }
  let hasOpenBracket = false

  let pos = 0
  while (pos < len) {
    const lineStart = pos
    let contentEnd = pos
    while (contentEnd < len) {
      const ch = markdown.charCodeAt(contentEnd)
      if (ch === CODE_LF || ch === CODE_CR) break
      contentEnd += 1
    }
    let lineEnd = contentEnd
    let terminated = false
    if (contentEnd < len) {
      terminated = true
      if (
        markdown.charCodeAt(contentEnd) === CODE_CR &&
        markdown.charCodeAt(contentEnd + 1) === CODE_LF
      ) {
        lineEnd = contentEnd + 2
      } else {
        lineEnd = contentEnd + 1
      }
    }
    pos = lineEnd

    const { indent, firstNonSpace } = measureIndent(markdown, lineStart, contentEnd)
    const isWhitespaceOnly = firstNonSpace >= contentEnd
    const isBlank = terminated && isWhitespaceOnly

    // Guard against link reference definitions & GFM footnote definitions outside code blocks.
    const inCodeBlock =
      state.kind === 'fence' || (state.kind === 'indented' && (isWhitespaceOnly || indent >= 4))
    if (isWhitespaceOnly) {
      hasOpenBracket = false
    } else if (!inCodeBlock) {
      const allowIndented = state.kind === 'list'
      if (isLinkReferenceDefLine(markdown, lineStart, contentEnd, allowIndented)) {
        return [markdown]
      }
      if (hasOpenBracket) {
        const res = lineClosesMultilineLinkRefDef(markdown, lineStart, contentEnd, allowIndented)
        if (res === 'closed-def') return [markdown]
        if (res === 'closed-other') hasOpenBracket = false
      }
    }

    // Re-process loop handles closing a block and starting the next block on the same line.
    for (let pass = 0; pass < 2; pass++) {
      if (state.kind === 'none') {
        if (isWhitespaceOnly) break
        if (!terminated) {
          state = {
            kind: 'paragraph',
            start: lineStart,
            lastEnd: lineEnd,
            lastLineStart: lineStart,
            lastContentEnd: contentEnd,
            hasTableDelimiter: false
          }
          break
        }
        if (indent >= 4) {
          state = { kind: 'indented', start: lineStart, lastEnd: lineEnd }
          hasOpenBracket = false
          break
        }
        const fence = parseFenceOpen(markdown, firstNonSpace, contentEnd, indent)
        if (fence) {
          state = { kind: 'fence', start: lineStart, char: fence.char, length: fence.length }
          hasOpenBracket = false
          break
        }
        if (isAtxHeading(markdown, firstNonSpace, contentEnd, indent)) {
          blocks.push(markdown.slice(lineStart, lineEnd))
          hasOpenBracket = false
          break
        }
        if (isThematicBreak(markdown, firstNonSpace, contentEnd, indent)) {
          blocks.push(markdown.slice(lineStart, lineEnd))
          hasOpenBracket = false
          break
        }
        if (indent <= 3 && markdown.charCodeAt(firstNonSpace) === CODE_GT) {
          state = { kind: 'blockquote', start: lineStart, lastEnd: lineEnd, sawLazy: false }
          hasOpenBracket = lineHasUnclosedLeadingBracket(markdown, lineStart, contentEnd, false)
          break
        }
        const listMarker = parseListMarker(markdown, firstNonSpace, contentEnd, indent)
        if (listMarker) {
          state = {
            kind: 'list',
            start: lineStart,
            lastEnd: lineEnd,
            ordered: listMarker.ordered,
            marker: listMarker.marker,
            contentIndent: listMarker.contentIndent,
            seenBlank: false,
            sawLazy: false
          }
          hasOpenBracket = lineHasUnclosedLeadingBracket(markdown, lineStart, contentEnd, true)
          break
        }
        const htmlKind = detectHtmlBlock(markdown, firstNonSpace, contentEnd, indent, true)
        if (htmlKind !== null) {
          hasOpenBracket = false
          if (htmlKind <= 5 && matchesHtmlEnd(markdown, lineStart, contentEnd, htmlKind)) {
            blocks.push(markdown.slice(lineStart, lineEnd))
          } else {
            state = { kind: 'html', start: lineStart, lastEnd: lineEnd, endKind: htmlKind }
          }
          break
        }
        state = {
          kind: 'paragraph',
          start: lineStart,
          lastEnd: lineEnd,
          lastLineStart: lineStart,
          lastContentEnd: contentEnd,
          hasTableDelimiter: false
        }
        hasOpenBracket = lineHasUnclosedLeadingBracket(markdown, lineStart, contentEnd, false)
        break
      }

      if (state.kind === 'fence') {
        if (
          terminated &&
          isFenceClose(markdown, firstNonSpace, contentEnd, indent, state.char, state.length)
        ) {
          blocks.push(markdown.slice(state.start, lineEnd))
          state = { kind: 'none' }
        }
        break
      }

      if (state.kind === 'html') {
        if (state.endKind === 6) {
          if (isBlank) {
            blocks.push(markdown.slice(state.start, state.lastEnd))
            state = { kind: 'none' }
          } else if (!isWhitespaceOnly) {
            state.lastEnd = lineEnd
          }
        } else if (terminated && matchesHtmlEnd(markdown, lineStart, contentEnd, state.endKind)) {
          blocks.push(markdown.slice(state.start, lineEnd))
          state = { kind: 'none' }
        } else if (!isWhitespaceOnly) {
          state.lastEnd = lineEnd
        }
        break
      }

      if (state.kind === 'indented') {
        if (isWhitespaceOnly) break
        if (indent >= 4) {
          state.lastEnd = lineEnd
          break
        }
        blocks.push(markdown.slice(state.start, state.lastEnd))
        state = { kind: 'none' }
        continue
      }

      if (state.kind === 'blockquote') {
        if (isBlank) {
          blocks.push(markdown.slice(state.start, state.lastEnd))
          state = { kind: 'none' }
          break
        }
        if (indent <= 3 && markdown.charCodeAt(firstNonSpace) === CODE_GT) {
          state.lastEnd = lineEnd
          state.sawLazy = false
          if (lineHasUnclosedLeadingBracket(markdown, lineStart, contentEnd, false)) {
            hasOpenBracket = true
          }
          break
        }
        if (!terminated) break
        if (
          state.sawLazy &&
          isThematicBreak(markdown, firstNonSpace, contentEnd, indent) &&
          isSetextUnderline(markdown, firstNonSpace, contentEnd, indent)
        ) {
          blocks.push(markdown.slice(state.start, lineEnd))
          state = { kind: 'none' }
          hasOpenBracket = false
          break
        }
        const interrupts =
          isAtxHeading(markdown, firstNonSpace, contentEnd, indent) ||
          parseFenceOpen(markdown, firstNonSpace, contentEnd, indent) !== null ||
          isThematicBreak(markdown, firstNonSpace, contentEnd, indent) ||
          parseListMarker(markdown, firstNonSpace, contentEnd, indent) !== null ||
          detectHtmlBlock(markdown, firstNonSpace, contentEnd, indent) !== null
        if (interrupts) {
          blocks.push(markdown.slice(state.start, state.lastEnd))
          state = { kind: 'none' }
          continue
        }
        state.lastEnd = lineEnd
        state.sawLazy = true
        if (lineHasUnclosedLeadingBracket(markdown, lineStart, contentEnd, false)) {
          hasOpenBracket = true
        }
        break
      }

      if (state.kind === 'list') {
        if (isWhitespaceOnly) {
          if (terminated) state.seenBlank = true
          break
        }
        if (indent >= state.contentIndent) {
          state.lastEnd = lineEnd
          state.seenBlank = false
          state.sawLazy = false
          if (lineHasUnclosedLeadingBracket(markdown, lineStart, contentEnd, true)) {
            hasOpenBracket = true
          }
          break
        }
        if (!terminated) {
          if (
            state.seenBlank &&
            !canPartialLineContinueList(markdown, firstNonSpace, contentEnd, indent, state)
          ) {
            blocks.push(markdown.slice(state.start, state.lastEnd))
            state = { kind: 'none' }
            continue
          }
          break
        }
        const marker = parseListMarker(markdown, firstNonSpace, contentEnd, indent)
        if (marker && marker.ordered === state.ordered && marker.marker === state.marker) {
          state.contentIndent = marker.contentIndent
          state.lastEnd = lineEnd
          state.seenBlank = false
          state.sawLazy = false
          if (lineHasUnclosedLeadingBracket(markdown, lineStart, contentEnd, true)) {
            hasOpenBracket = true
          }
          break
        }
        if (state.seenBlank) {
          blocks.push(markdown.slice(state.start, state.lastEnd))
          state = { kind: 'none' }
          continue
        }
        if (
          state.sawLazy &&
          isThematicBreak(markdown, firstNonSpace, contentEnd, indent) &&
          isSetextUnderline(markdown, firstNonSpace, contentEnd, indent)
        ) {
          blocks.push(markdown.slice(state.start, lineEnd))
          state = { kind: 'none' }
          hasOpenBracket = false
          break
        }
        const interrupts =
          marker !== null ||
          isAtxHeading(markdown, firstNonSpace, contentEnd, indent) ||
          parseFenceOpen(markdown, firstNonSpace, contentEnd, indent) !== null ||
          isThematicBreak(markdown, firstNonSpace, contentEnd, indent) ||
          (indent <= 3 && markdown.charCodeAt(firstNonSpace) === CODE_GT) ||
          detectHtmlBlock(markdown, firstNonSpace, contentEnd, indent) !== null
        if (interrupts) {
          blocks.push(markdown.slice(state.start, state.lastEnd))
          state = { kind: 'none' }
          continue
        }
        state.lastEnd = lineEnd
        state.sawLazy = true
        if (lineHasUnclosedLeadingBracket(markdown, lineStart, contentEnd, true)) {
          hasOpenBracket = true
        }
        break
      }

      // state.kind === 'paragraph'
      if (isBlank) {
        blocks.push(markdown.slice(state.start, state.lastEnd))
        state = { kind: 'none' }
        break
      }
      if (!terminated) break

      if (
        !state.hasTableDelimiter &&
        isSetextUnderline(markdown, firstNonSpace, contentEnd, indent)
      ) {
        blocks.push(markdown.slice(state.start, lineEnd))
        state = { kind: 'none' }
        hasOpenBracket = false
        break
      }
      if (!state.hasTableDelimiter) {
        const delimCells = countTableDelimiterCells(markdown, firstNonSpace, contentEnd, indent)
        if (
          delimCells > 0 &&
          countTableRowCells(markdown, state.lastLineStart, state.lastContentEnd) === delimCells
        ) {
          state.hasTableDelimiter = true
          state.lastLineStart = lineStart
          state.lastContentEnd = contentEnd
          state.lastEnd = lineEnd
          break
        }
      }
      const listMarker = parseListMarker(markdown, firstNonSpace, contentEnd, indent)
      const listInterrupts = state.hasTableDelimiter
        ? listMarker !== null
        : listMarker !== null &&
          !listMarker.isEmpty &&
          (!listMarker.ordered || listMarker.isStartOne)
      const interrupts =
        (state.hasTableDelimiter && indent >= 4) ||
        listInterrupts ||
        isAtxHeading(markdown, firstNonSpace, contentEnd, indent) ||
        parseFenceOpen(markdown, firstNonSpace, contentEnd, indent) !== null ||
        isThematicBreak(markdown, firstNonSpace, contentEnd, indent) ||
        (indent <= 3 && markdown.charCodeAt(firstNonSpace) === CODE_GT) ||
        detectHtmlBlock(markdown, firstNonSpace, contentEnd, indent, state.hasTableDelimiter) !==
          null
      if (interrupts) {
        blocks.push(markdown.slice(state.start, state.lastEnd))
        state = { kind: 'none' }
        continue
      }
      if (lineHasUnclosedLeadingBracket(markdown, lineStart, contentEnd, false)) {
        hasOpenBracket = true
      }
      state.lastLineStart = lineStart
      state.lastContentEnd = contentEnd
      state.lastEnd = lineEnd
      break
    }
  }

  if (state.kind !== 'none') {
    if (
      state.kind === 'fence' ||
      state.kind === 'html' ||
      hasNonBlank(markdown, state.lastEnd, len)
    ) {
      blocks.push(markdown.slice(state.start))
    } else {
      blocks.push(markdown.slice(state.start, state.lastEnd))
    }
  }

  return blocks
}
