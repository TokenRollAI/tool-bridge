import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Skeleton } from '@/components/ui/skeleton'
import { useHelpMarkdown } from '@/lib/queries'
import { Card } from '@/components/ui/card'

/** ~help 的可读 Markdown 表现(协议默认表现,对等 `tb help <path>`)。 */
export function InspectorHelpDoc({ path }: { path: string }) {
  const md = useHelpMarkdown(path)
  if (md.isPending) return <Skeleton className="h-40 w-full rounded-[14px]" />
  if (md.isError) return <p className="text-sm text-destructive">{md.error.message}</p>
  return (
    <Card className="prose prose-sm dark:prose-invert max-w-none overflow-x-auto rounded-[14px] px-4 py-3.5 break-words prose-pre:max-w-full prose-pre:overflow-x-auto prose-pre:rounded-[10px] prose-pre:bg-[var(--juice-w6)] prose-pre:text-xs prose-code:font-mono" variant="slab">
      <Markdown remarkPlugins={[remarkGfm]}>{md.data}</Markdown>
    </Card>
  )
}
