import Markdown from 'react-markdown'
import { ReviewText } from './ReviewText'

const elements = [
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote',
  'strong', 'em', 'br', 'hr', 'pre', 'code',
]

type SourceNode = { position?: { end: { offset?: number }, start: { offset?: number } } }

export function MaterialContent({ content, markdown, raw }: { content: string, markdown: boolean, raw: boolean }) {
  if (raw || !content) return <ReviewText content={content} />
  if (!markdown) {
    return <p aria-label="文件正文" className="text-sm leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">{content}</p>
  }

  // Preserve the exact spelling as a text node, never as a URL, HTML or an image.
  function literal(_state: unknown, node: SourceNode) {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    return { type: 'text' as const, value: start === undefined || end === undefined ? '' : content.slice(start, end) }
  }

  return (
    <div
      aria-label="文件正文"
      className="prose prose-sm dark:prose-invert min-w-0 max-w-none text-foreground [overflow-wrap:anywhere] prose-headings:mt-4 prose-headings:mb-2 prose-headings:font-semibold prose-headings:text-foreground prose-h1:text-lg prose-h2:text-base prose-h3:text-base prose-p:my-2 prose-p:leading-6 prose-ul:my-2 prose-ol:my-2 prose-li:my-1 prose-pre:whitespace-pre-wrap prose-pre:text-xs [&>:first-child]:mt-0 [&>:last-child]:mb-0"
    >
      <Markdown
        allowedElements={elements}
        remarkRehypeOptions={{ handlers: {
          html: literal, link: literal, image: literal, linkReference: literal, imageReference: literal, definition: literal,
        } }}
        skipHtml
        urlTransform={() => null}
      >
        {content}
      </Markdown>
    </div>
  )
}
