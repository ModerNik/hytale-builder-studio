import {
  createElement,
  isValidElement,
  type ComponentProps,
  type ReactElement,
  type ReactNode
} from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { describe, expect, it } from 'vitest'
import { splitStreamingMarkdownBlocks } from './markdown-blocks'
import { Prose } from './Prose'

const GFM = [remarkGfm]

function renderWhole(markdown: string): string {
  return renderToStaticMarkup(createElement(Markdown, { remarkPlugins: GFM }, markdown))
}

function renderSplit(markdown: string): string {
  const blocks = splitStreamingMarkdownBlocks(markdown)
  return blocks
    .map((block) => renderToStaticMarkup(createElement(Markdown, { remarkPlugins: GFM }, block)))
    .filter((html) => html.length > 0)
    .join('\n')
}

// mdast-util-to-hast emits a single "\n" text node between sibling top-level HTML blocks inside
// one <Markdown>, whereas separate <MarkdownBlock> siblings omit that inter-block whitespace
// (browsers collapse it identically in block layout). Normalize only inter-block boundaries
// outside <pre> so every tag, attribute, text node, and code-block newline is compared verbatim.
function normalizeInterBlockNewlines(html: string): string {
  const parts = html.split(/(<pre>[\s\S]*?<\/pre>)/g)
  return parts
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/>\n</g, '><').replace(/^\n+|\n+$/g, '')))
    .join('')
}

describe('splitStreamingMarkdownBlocks', () => {
  it('handles empty and whitespace-only input', () => {
    expect(splitStreamingMarkdownBlocks('')).toEqual([])
    expect(splitStreamingMarkdownBlocks('   \n\n\t\r\n  ')).toEqual([])
  })

  it('splits paragraphs separated by blank lines while preserving multi-line paragraphs', () => {
    const md = 'First line\nstill first paragraph.\n\n\nSecond paragraph.\n\nThird'
    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks).toEqual(['First line\nstill first paragraph.\n', 'Second paragraph.\n', 'Third'])
    expect(renderSplit(md)).toBe(renderWhole(md))
  })

  it('splits ATX headings and setext headings without splitting #hashtags or mid-heading', () => {
    const md = [
      '# Main heading',
      'Paragraph immediately after heading.',
      '',
      'Setext H1',
      '===',
      'Setext H2',
      '---',
      '#hashtag is a paragraph',
      '',
      '####### seven hashes is a paragraph'
    ].join('\n')

    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks.length).toBe(6)
    expect(blocks[0]).toBe('# Main heading\n')
    expect(blocks[1]).toBe('Paragraph immediately after heading.\n')
    expect(blocks[2]).toBe('Setext H1\n===\n')
    expect(blocks[3]).toBe('Setext H2\n---\n')
    expect(renderSplit(md)).toBe(renderWhole(md))
  })

  it('splits thematic breaks cleanly', () => {
    const md = 'Above\n\n---\n\n***\n\n_ _ _\n\nBelow'
    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks).toEqual(['Above\n', '---\n', '***\n', '_ _ _\n', 'Below'])
    expect(renderSplit(md)).toBe(renderWhole(md))
  })

  it('keeps fenced code blocks intact across blank lines, nested fences, and tilde fences', () => {
    const md = [
      'Before code:',
      '```ts',
      'const a = 1',
      '',
      'const b = 2',
      '```ts',
      '~~~',
      '```',
      '',
      '~~~~markdown',
      '```js',
      'console.log(1)',
      '',
      '```',
      '~~~~',
      '',
      'After code.'
    ].join('\n')

    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks).toHaveLength(4)
    expect(blocks[0]).toBe('Before code:\n')
    expect(blocks[1]).toContain('const a = 1\n\nconst b = 2')
    expect(blocks[2]).toContain('~~~~markdown')
    expect(blocks[3]).toBe('After code.')
    expect(renderSplit(md)).toBe(renderWhole(md))
  })

  it('does not treat inline backtick code spans as fenced code blocks', () => {
    const md = '```inline code```\n\nNext paragraph'
    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks).toEqual(['```inline code```\n', 'Next paragraph'])
    expect(renderSplit(md)).toBe(renderWhole(md))
  })

  it('keeps unclosed fences and unterminated closing fences in the open block', () => {
    const unclosed = 'Intro\n\n```py\ndef f():\n\n    return 1'
    expect(splitStreamingMarkdownBlocks(unclosed)).toEqual([
      'Intro\n',
      '```py\ndef f():\n\n    return 1'
    ])

    // Closing fence without trailing newline might still receive info chars (e.g. ```a)
    const almostClosed = '```py\nprint(1)\n```'
    expect(splitStreamingMarkdownBlocks(almostClosed)).toEqual(['```py\nprint(1)\n```'])
    const notClosed = '```py\nprint(1)\n```a\nmore'
    expect(splitStreamingMarkdownBlocks(notClosed)).toEqual(['```py\nprint(1)\n```a\nmore'])
    expect(renderSplit(notClosed)).toBe(renderWhole(notClosed))
  })

  it('keeps indented code blocks intact across blank lines and tabs', () => {
    const md = 'Intro\n\n    line 1\n\n\tline 2\n\nAfter indented.'
    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks).toEqual(['Intro\n', '    line 1\n\n\tline 2\n', 'After indented.'])
    expect(renderSplit(md)).toBe(renderWhole(md))
  })

  it('keeps tight, loose, nested, task, and fenced-code-containing lists intact', () => {
    const md = [
      '- item 1',
      '  - nested a',
      '  - nested b',
      '',
      '  continuation paragraph',
      '',
      '  ```py',
      '  x = 1',
      '',
      '  y = 2',
      '  ```',
      '',
      '- item 2',
      '',
      '1. ordered one',
      '',
      '2. ordered two',
      '',
      '- [x] done',
      '- [ ] todo',
      '',
      'Closing paragraph.'
    ].join('\n')

    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks).toHaveLength(4)
    expect(blocks[0]).toContain('- item 1')
    expect(blocks[0]).toContain('- item 2')
    expect(blocks[1]).toContain('1. ordered one')
    expect(blocks[1]).toContain('2. ordered two')
    expect(blocks[2]).toContain('- [x] done')
    expect(blocks[3]).toBe('Closing paragraph.')
    expect(renderSplit(md)).toBe(renderWhole(md))
  })

  it('keeps blockquotes (including lazy continuations and nested quotes) intact', () => {
    const md = [
      '> First line',
      'lazy continuation',
      '> > nested quote',
      '>',
      '> second paragraph in quote',
      '',
      '> Separate quote',
      '',
      'After quotes.'
    ].join('\n')

    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks).toHaveLength(3)
    expect(renderSplit(md)).toBe(renderWhole(md))
  })

  it('keeps GFM tables intact and separates surrounding blocks', () => {
    const md = [
      'Summary:',
      '',
      '| Part | Blocks | Approved |',
      '| --- | ---: | :---: |',
      '| keep | 2,940 | yes |',
      '| gatehouse | 1,204 | no |',
      '',
      'a | b',
      '--- | ---',
      '1 | 2',
      '',
      'Done.'
    ].join('\n')

    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks).toHaveLength(4)
    expect(blocks[1]).toContain('| Part | Blocks | Approved |')
    expect(blocks[2]).toContain('a | b')
    expect(renderSplit(md)).toBe(renderWhole(md))
  })

  it('keeps HTML blocks (comments, pre, type 6, type 7) intact across blank lines', () => {
    const md = [
      '<!-- multi-line',
      '',
      'comment -->',
      '',
      '<pre>',
      'line 1',
      '',
      'line 2',
      '</pre>',
      '',
      '<div>',
      'inside div',
      '</div>',
      '',
      '<custom-tag>',
      '# Not a heading inside type 7 HTML',
      '- not a list either',
      '',
      'After HTML.'
    ].join('\n')

    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks).toHaveLength(5)
    expect(renderSplit(md)).toBe(renderWhole(md))

    // HTML type 7 cannot interrupt a paragraph, so a following heading still interrupts the paragraph.
    const paraThenType7 = 'Paragraph line\n<custom-tag>\n# Real heading\n'
    expect(renderSplit(paraThenType7)).toBe(renderWhole(paraThenType7))
  })

  it('handles GFM table interruptions and mismatched header/delimiter rows accurately', () => {
    const tableThenLooseList = '| a | b |\n| --- | --- |\n| 1 | 2 |\n- item 1\n\n- item 2\n'
    expect(renderSplit(tableThenLooseList)).toBe(renderWhole(tableThenLooseList))

    const tableThenIndented = '| a | b |\n| --- | --- |\n| 1 | 2 |\n    code 1\n\n    code 2\n'
    expect(renderSplit(tableThenIndented)).toBe(renderWhole(tableThenIndented))

    const tableThenType7 = '| a | b |\n| --- | --- |\n| 1 | 2 |\n<custom-tag>\n# Not heading\n'
    expect(renderSplit(tableThenType7)).toBe(renderWhole(tableThenType7))

    // Escaped pipes in header row must not miscount columns.
    const escapedPipeTable = '| a \\| b | c |\n| --- | --- |\n| 1 | 2 |\n- a\n\n- b\n'
    expect(renderSplit(escapedPipeTable)).toBe(renderWhole(escapedPipeTable))

    // Mismatched column counts are NOT tables, so setext underlines and indented lines behave as paragraphs.
    const falseTableSetext = 'Hello\n| --- | --- |\n---\n'
    expect(renderSplit(falseTableSetext)).toBe(renderWhole(falseTableSetext))

    const falseTableIndented = 'Hello\n| --- | --- |\n    indented\n'
    expect(renderSplit(falseTableIndented)).toBe(renderWhole(falseTableIndented))
  })

  it('preserves setext headings after blockquote or list non-marker lines', () => {
    const quoteThenSetext = '> # heading\nNot in quote\n---\nNext para\n'
    expect(renderSplit(quoteThenSetext)).toBe(renderWhole(quoteThenSetext))

    const listThenSetext = '- # heading\nNot in list\n---\nNext para\n'
    expect(renderSplit(listThenSetext)).toBe(renderWhole(listThenSetext))

    const quoteLazyHr = '> quote\nlazy line\n---\nNext para\n'
    expect(renderSplit(quoteLazyHr)).toBe(renderWhole(quoteLazyHr))
  })

  it('handles CRLF line endings identically to LF', () => {
    const md = [
      '# Title',
      '',
      'First paragraph.',
      '',
      '```js',
      'const x = 1',
      '',
      'const y = 2',
      '```',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      'End.'
    ].join('\r\n')

    const blocks = splitStreamingMarkdownBlocks(md)
    expect(blocks).toHaveLength(5)
    expect(renderSplit(md)).toBe(renderWhole(md))
  })

  it('falls back cleanly to single-block parsing when link reference or footnote definitions exist', () => {
    const refLink = 'Read the [guide][g].\n\nSecond paragraph.\n\n[g]: https://example.com'
    expect(splitStreamingMarkdownBlocks(refLink)).toEqual([refLink])
    expect(renderSplit(refLink)).toBe(renderWhole(refLink))

    const multilineRef = 'See [x][a\nb].\n\n[a\nb]: https://example.com'
    expect(splitStreamingMarkdownBlocks(multilineRef)).toEqual([multilineRef])
    expect(renderSplit(multilineRef)).toBe(renderWhole(multilineRef))

    const quotedRef = 'See [x][q].\n\n> [q]: https://example.com'
    expect(splitStreamingMarkdownBlocks(quotedRef)).toEqual([quotedRef])
    expect(renderSplit(quotedRef)).toBe(renderWhole(quotedRef))

    const listRef = 'See [x][l].\n\n- [l]: https://example.com'
    expect(splitStreamingMarkdownBlocks(listRef)).toEqual([listRef])
    expect(renderSplit(listRef)).toBe(renderWhole(listRef))

    const footnote = 'A claim[^1].\n\nMore text.\n\n[^1]: The source.'
    expect(splitStreamingMarkdownBlocks(footnote)).toEqual([footnote])
    expect(renderSplit(footnote)).toBe(renderWhole(footnote))

    const wideListRef = 'See [x][r].\n\n10. item 1\n\n    [r]: https://example.com\n'
    expect(splitStreamingMarkdownBlocks(wideListRef)).toEqual([wideListRef])
    expect(renderSplit(wideListRef)).toBe(renderWhole(wideListRef))

    const nestedListRef = 'See [x][r].\n\n- a\n  - b\n    [r]: https://example.com\n'
    expect(splitStreamingMarkdownBlocks(nestedListRef)).toEqual([nestedListRef])
    expect(renderSplit(nestedListRef)).toBe(renderWhole(nestedListRef))

    const listFootnote = 'Claim[^1].\n\n10. item\n\n    [^1]: note\n'
    expect(splitStreamingMarkdownBlocks(listFootnote)).toEqual([listFootnote])
    expect(renderSplit(listFootnote)).toBe(renderWhole(listFootnote))

    const multilineQuotedRef = 'See [x][a b].\n\n> [a\n> b]: https://example.com\n'
    expect(splitStreamingMarkdownBlocks(multilineQuotedRef)).toEqual([multilineQuotedRef])
    expect(renderSplit(multilineQuotedRef)).toBe(renderWhole(multilineQuotedRef))

    const multilineListRef = 'See [x][a\nb].\n\n- [a\n  b]: https://example.com\n'
    expect(splitStreamingMarkdownBlocks(multilineListRef)).toEqual([multilineListRef])
    expect(renderSplit(multilineListRef)).toBe(renderWhole(multilineListRef))

    const threeLineRef = 'See [x][a b c].\n\n[a\nb\nc]: https://example.com\n'
    expect(splitStreamingMarkdownBlocks(threeLineRef)).toEqual([threeLineRef])
    expect(renderSplit(threeLineRef)).toBe(renderWhole(threeLineRef))
  })

  it('does not disable splitting when link-ref syntax appears inside fenced or indented code', () => {
    const fenced = [
      'Intro paragraph.',
      '',
      '```markdown',
      '[example]: https://example.com',
      '```',
      '',
      'Outro paragraph.'
    ].join('\n')
    expect(splitStreamingMarkdownBlocks(fenced)).toHaveLength(3)
    expect(renderSplit(fenced)).toBe(renderWhole(fenced))

    const indented = 'Intro paragraph.\n\n    [example]: https://example.com\n\nOutro paragraph.'
    expect(splitStreamingMarkdownBlocks(indented)).toHaveLength(3)
    expect(renderSplit(indented)).toBe(renderWhole(indented))
  })

  it('preserves monotonic completed-block prefix invariants and HTML parity across streaming growth', () => {
    const fullDoc = [
      '## Plan',
      '',
      'I will update the watchtower walls and roof.',
      '',
      '1. Raise the keep to **22 blocks**',
      '   - Add a cobblestone ring',
      '',
      '   Keep the silhouette readable.',
      '',
      '2. Swap the roof to dark oak',
      '',
      '```python',
      'def roof():',
      '    # blank line inside fence',
      '',
      '    return "dark_oak"',
      '```',
      '',
      '| Part | Blocks |',
      '| --- | ---: |',
      '| keep | 2,940 |',
      '| roof | 840 |',
      '',
      '> Checked against DESIGN.md.',
      '',
      'Ready for review.'
    ].join('\n')

    let prevCompleted: string[] = []
    // Step by 1 character through the first 120 chars and by 5 chars across the entire document.
    const steps: number[] = []
    for (let i = 1; i <= Math.min(120, fullDoc.length); i++) steps.push(i)
    for (let i = 125; i < fullDoc.length; i += 5) steps.push(i)
    steps.push(fullDoc.length)

    for (const end of steps) {
      const prefix = fullDoc.slice(0, end)
      const blocks = splitStreamingMarkdownBlocks(prefix)

      // Every previously completed block must remain bit-for-bit identical at the same index.
      expect(blocks.length).toBeGreaterThanOrEqual(prevCompleted.length)
      for (let k = 0; k < prevCompleted.length; k++) {
        expect(blocks[k]).toBe(prevCompleted[k])
      }

      // Rendered HTML of split blocks must match whole-document rendering at every prefix.
      expect(renderSplit(prefix)).toBe(renderWhole(prefix))

      // Blocks strictly before the trailing block are completed.
      if (blocks.length > 1) {
        prevCompleted = blocks.slice(0, -1)
      }
    }

    expect(prevCompleted.length).toBeGreaterThanOrEqual(6)
  })

  it('does not prematurely close a paragraph on trailing spaces before a newline', () => {
    const partial = 'First line\n   '
    const continued = 'First line\n   continued'
    expect(splitStreamingMarkdownBlocks(partial)).toEqual(['First line\n'])
    expect(splitStreamingMarkdownBlocks(continued)).toEqual(['First line\n   continued'])
    expect(renderSplit(continued)).toBe(renderWhole(continued))
  })

  it('does not prematurely close a list on partial continuation prefixes after a blank line', () => {
    expect(splitStreamingMarkdownBlocks('- item 1\n\n-')).toEqual(['- item 1\n\n-'])
    expect(splitStreamingMarkdownBlocks('- item 1\n\n ')).toEqual(['- item 1\n'])
    expect(splitStreamingMarkdownBlocks('1. item 1\n\n2')).toEqual(['1. item 1\n\n2'])
    expect(splitStreamingMarkdownBlocks('1. item 1\n\n2.')).toEqual(['1. item 1\n\n2.'])
    // Non-continuable prefix immediately closes the list so the next paragraph streams incrementally.
    expect(splitStreamingMarkdownBlocks('- item 1\n\nNext')).toEqual(['- item 1\n', 'Next'])
  })

  it('scales linearly when streaming a long multi-block reply (splitting + memoized block parses)', () => {
    const sections: string[] = []
    for (let i = 0; i < 30; i++) {
      sections.push(
        `### Section ${i + 1}\n\nParagraph ${i + 1} with **bold**, \`code\`, and [link](https://example.com/${i}).\n\n\`\`\`ts\nexport const n${i} = ${i}\n\nexport const m${i} = ${i + 1}\n\`\`\``
      )
    }
    const doc = sections.join('\n\n')

    // Simulate 120 streaming deltas (50ms batches over a 6s reply) and count how many times
    // react-markdown would parse a block with memoization vs full-document reparsing.
    const step = Math.max(1, Math.floor(doc.length / 120))
    const prevBlockByIndex = new Map<number, string>()
    let parsedCharsIncremental = 0
    let parsedCharsFull = 0

    const t0 = performance.now()
    for (let end = step; end <= doc.length; end += step) {
      const prefix = doc.slice(0, end)
      const blocks = splitStreamingMarkdownBlocks(prefix)
      parsedCharsFull += prefix.length
      for (let i = 0; i < blocks.length; i++) {
        if (prevBlockByIndex.get(i) !== blocks[i]) {
          prevBlockByIndex.set(i, blocks[i])
          parsedCharsIncremental += blocks[i].length
        }
      }
    }
    const splitElapsedMs = performance.now() - t0

    // Incremental memoized parsing processes far fewer characters than full-document reparsing
    // (O(N) vs O(N^2)), and the pure splitter completes all 120 ticks in just a few milliseconds.
    expect(parsedCharsIncremental).toBeLessThan(parsedCharsFull * 0.15)
    expect(splitElapsedMs).toBeLessThan(250)
  })
})

describe('Prose streaming parity and memoization', () => {
  const sample = [
    '## Summary',
    '',
    'See [Hytale Wiki](https://hytale.fandom.com) and [local](#section).',
    '',
    '- item one',
    '- item two',
    '',
    '```ts',
    'const x = 1',
    '',
    'const y = 2',
    '```',
    '',
    '| Col | Val |',
    '| --- | ---: |',
    '| a | 1 |',
    '',
    'Final paragraph.'
  ].join('\n')

  const renderProse = (props: ComponentProps<typeof Prose>): string =>
    renderToStaticMarkup(createElement(Prose, props))

  it('renders identical HTML for streaming={true} and streaming={false} across variants', () => {
    for (const variant of ['docs', 'chat', 'log'] as const) {
      const settled = renderProse({ variant, children: sample })
      const live = renderProse({ variant, streaming: true, children: sample })
      expect(normalizeInterBlockNewlines(live)).toBe(normalizeInterBlockNewlines(settled))
    }
  })

  it('preserves custom components and reference-link fallback in streaming mode', () => {
    const components: Components = {
      strong: ({ children }) => createElement('strong', { 'data-custom': 'yes' }, children)
    }
    const md = '**Bold** text and [ref][r].\n\n[r]: https://example.com'
    const settled = renderProse({ components, children: md })
    const live = renderProse({ components, streaming: true, children: md })
    expect(live).toBe(settled)
    expect(live).toContain('data-custom="yes"')
    expect(live).toContain('https://example.com')
  })

  it('memoizes completed blocks so only the trailing open block receives changed props on deltas', () => {
    const REACT_MEMO = Symbol.for('react.memo')
    type ProseProps = {
      children: string
      variant?: 'docs' | 'chat' | 'log'
      streaming?: boolean
      components?: Components
      className?: string
    }
    const proseMemo = Prose as unknown as {
      $$typeof: symbol
      type: (props: ProseProps) => ReactElement<{ children: ReactNode }>
    }
    expect(proseMemo.$$typeof).toBe(REACT_MEMO)

    const captureBlockElements = (
      props: ProseProps
    ): ReactElement<{
      content: string
      components: Components
    }>[] => {
      let tree: ReactElement<{ children: ReactNode }> | null = null
      function Probe(): ReactElement {
        tree = proseMemo.type(props)
        return tree
      }
      renderToStaticMarkup(createElement(Probe))
      const rawChildren = tree!.props.children
      const list = Array.isArray(rawChildren) ? rawChildren : [rawChildren]
      return list.filter(isValidElement) as ReactElement<{
        content: string
        components: Components
      }>[]
    }

    const deltas = [
      '## Heading\n\nFirst paragraph.\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nTrailing',
      '## Heading\n\nFirst paragraph.\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nTrailing chunk 2',
      '## Heading\n\nFirst paragraph.\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nTrailing chunk 2 + 3'
    ]

    // Track how many times each memoized MarkdownBlock would re-render across streaming deltas
    // using React.memo's exact key + shallow prop equality contract.
    const prevByKey = new Map<string, { content: string; components: Components }>()
    const rendersByKey = new Map<string, number>()

    for (const text of deltas) {
      const elements = captureBlockElements({ children: text, variant: 'chat', streaming: true })
      expect(elements).toHaveLength(4)
      for (const el of elements) {
        const blockType = el.type as unknown as { $$typeof?: symbol }
        expect(blockType.$$typeof).toBe(REACT_MEMO)
        const key = String(el.key)
        const prev = prevByKey.get(key)
        const unchanged =
          prev !== undefined &&
          Object.is(prev.content, el.props.content) &&
          Object.is(prev.components, el.props.components)
        if (!unchanged) {
          prevByKey.set(key, { content: el.props.content, components: el.props.components })
          rendersByKey.set(key, (rendersByKey.get(key) ?? 0) + 1)
        }
      }
    }

    // Completed blocks (keys 0, 1, 2) render once and never re-parse; only the trailing open
    // block (key 3) re-renders on each of the 3 streaming deltas.
    expect(rendersByKey.get('0')).toBe(1)
    expect(rendersByKey.get('1')).toBe(1)
    expect(rendersByKey.get('2')).toBe(1)
    expect(rendersByKey.get('3')).toBe(3)

    // Settled mode (streaming={false}) renders a single unsplit MarkdownBlock.
    const settledElements = captureBlockElements({
      children: deltas[deltas.length - 1],
      variant: 'chat',
      streaming: false
    })
    expect(settledElements).toHaveLength(1)
    expect(settledElements[0].props.content).toBe(deltas[deltas.length - 1])
  })
})
