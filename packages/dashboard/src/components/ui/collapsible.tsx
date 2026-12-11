import type * as React from 'react'
import { Collapsible as JuiceCollapsible } from '@tokenroll/juice/primitives'

function Collapsible({ ...props }: React.ComponentProps<typeof JuiceCollapsible.Root>) {
  return <JuiceCollapsible.Root data-slot="collapsible" {...props} />
}

function CollapsibleTrigger({
  ...props
}: React.ComponentProps<typeof JuiceCollapsible.Trigger>) {
  return <JuiceCollapsible.Trigger data-slot="collapsible-trigger" {...props} />
}

function CollapsibleContent({
  ...props
}: React.ComponentProps<typeof JuiceCollapsible.Content>) {
  return <JuiceCollapsible.Content data-slot="collapsible-content" {...props} />
}

export { Collapsible, CollapsibleContent, CollapsibleTrigger }
