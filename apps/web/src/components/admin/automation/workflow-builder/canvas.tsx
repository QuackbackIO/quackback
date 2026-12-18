import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useIntl } from 'react-intl'
import { Columns3, LayoutList, Minus, PanelRightOpen, Plus } from 'lucide-react'
import { cn } from '@/lib/shared/utils'
import { editorMessages as M } from './editor-messages'
import { StepList, type StepListProps } from './step-list'

/** Rules and Flow are two layouts of the same semantic tree. Native scrolling
 * keeps every insertion point reachable with touch, keyboard and zoom. */
export function WorkflowBuilderCanvas({
  onOpenInspector,
  footer,
  ...props
}: StepListProps & {
  onOpenInspector?: () => void
  footer?: ReactNode
}) {
  const intl = useIntl()
  const [flow, setFlow] = useState(false)
  const [zoom, setZoom] = useState(100)
  const plane = useRef<HTMLDivElement>(null)
  const forked = props.tree.steps.some((s) => 'paths' in s)
  const parallel = forked && flow
  const selection = props.selection
  const trace = props.trace
  useEffect(() => {
    const root = plane.current
    if (!root) return
    const target =
      root.querySelector<HTMLElement>('[data-hit=true].wf-path, [aria-pressed=true].wf-path') ??
      root.querySelector<HTMLElement>(
        '[aria-pressed=true].wf-card, .wf-connector [aria-pressed=true]'
      )
    if (target) target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    else if (parallel) root.scrollLeft = (root.scrollWidth - root.clientWidth) / 2
  }, [selection, parallel, trace])
  return (
    <div className="wf-canvas">
      {(forked || onOpenInspector) && (
        <div className="wf-viewbar">
          {forked && (
            <div role="group" aria-label={intl.formatMessage(M.view)}>
              <button type="button" aria-pressed={!parallel} onClick={() => setFlow(false)}>
                <LayoutList size={15} />
                {intl.formatMessage(M.rules)}
              </button>
              <button type="button" aria-pressed={parallel} onClick={() => setFlow(true)}>
                <Columns3 size={15} />
                {intl.formatMessage(M.flow)}
              </button>
            </div>
          )}
          <span className="flex-1" />
          {parallel && (
            <div className="wf-zoom">
              <button
                type="button"
                disabled={zoom <= 60}
                aria-label={intl.formatMessage(M.zoomOut)}
                onClick={() => setZoom(zoom - 10)}
              >
                <Minus size={16} />
              </button>
              <button
                type="button"
                aria-label={intl.formatMessage(M.resetZoom)}
                onClick={() => setZoom(100)}
              >
                {intl.formatNumber(zoom / 100, { style: 'percent' })}
              </button>
              <button
                type="button"
                disabled={zoom >= 150}
                aria-label={intl.formatMessage(M.zoomIn)}
                onClick={() => setZoom(zoom + 10)}
              >
                <Plus size={16} />
              </button>
            </div>
          )}
          {onOpenInspector && (
            <button
              type="button"
              aria-label={intl.formatMessage(M.inspector)}
              title={intl.formatMessage(M.inspector)}
              onClick={onOpenInspector}
            >
              <PanelRightOpen size={16} />
            </button>
          )}
        </div>
      )}
      <div
        role="region"
        aria-label={intl.formatMessage(M.canvas)}
        tabIndex={0}
        className="wf-plane"
        ref={plane}
      >
        <div
          className={cn('wf-diagram', parallel && 'wf-flow')}
          style={parallel ? { zoom: zoom / 100 } : undefined}
        >
          <StepList {...props} flow={parallel} />
        </div>
      </div>
      {footer}
    </div>
  )
}
