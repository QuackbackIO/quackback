/**
 * The `request_csat` block editor. Wait-for-rating is implicit (every
 * request_csat parks the run until rated — there's no fire-and-forget mode
 * in the runtime, see graph.ts's request_csat case), so the toggles here are
 * allow-typing-while-waiting and an optional comment prompt, plus which
 * rating digits (1–5, the fixed 5-emoji CSAT) branch into their own path —
 * the same "spawns paths via edges" mechanics reply_buttons uses, keyed by
 * exact rating digit instead of a button key (graph.ts's request_csat resume
 * case: `successorId(graph, node.id, String(rating))`).
 */
import { useIntl, type MessageDescriptor } from 'react-intl'
import { BLOCK_EDITOR_MESSAGES as M } from './block-messages'
import { useId } from 'react'
import { PlusIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { SettingRow } from '@/components/admin/settings/setting-row'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { BlockBodyField } from './block-body-field'
import { Field, usePathRemovalConfirm } from './shared'
import {
  RATING_EMOJI,
  RATING_KEYS,
  RATING_LABELS,
  RATING_MESSAGES,
  type RatingKey,
  type TreeStep,
} from '../../workflow-graph'

const DEFAULT_COMMENT_PROMPT = 'Anything you want to add?'

export function CsatEditor({
  step,
  onChange,
}: {
  step: Extract<TreeStep, { kind: 'request_csat' }>
  onChange: (step: TreeStep) => void
}) {
  const intl = useIntl()
  const t = (message: MessageDescriptor) => intl.formatMessage(message)
  const typingId = useId()
  const commentId = useId()
  const wiredKeys = new Set(step.paths.map((p) => p.key))
  const unwired = RATING_KEYS.filter((k) => !wiredKeys.has(k))

  const addPath = (key: (typeof RATING_KEYS)[number]) =>
    onChange({ ...step, paths: [...step.paths, { key, label: RATING_LABELS[key], steps: [] }] })
  const removePath = (key: string) =>
    onChange({ ...step, paths: step.paths.filter((p) => p.key !== key) })
  const ratingLabel = (key: string, stored: string) =>
    key in RATING_MESSAGES
      ? `${RATING_EMOJI[key as RatingKey]} ${t(RATING_MESSAGES[key as RatingKey])}`
      : stored
  const { requestRemove, confirmDialog } = usePathRemovalConfirm(step.paths, removePath, (p) =>
    ratingLabel(p.key, p.label)
  )

  return (
    <div className="space-y-3">
      <BlockBodyField
        label={t(M.prompt)}
        body={step.body}
        onChange={(body) => onChange({ ...step, body })}
        placeholder={t(M.howDidWeDo)}
      />

      <SettingRow
        label={t(M.letType)}
        description={t(M.letTypeFace)}
        htmlFor={typingId}
        className="py-2"
        control={
          <Switch
            id={typingId}
            aria-label={t(M.letType)}
            checked={step.allowTypingInterrupt}
            onCheckedChange={(allowTypingInterrupt) => onChange({ ...step, allowTypingInterrupt })}
          />
        }
      />

      <div className="space-y-2">
        <SettingRow
          label={t(M.askComment)}
          htmlFor={commentId}
          className="py-2"
          control={
            <Switch
              id={commentId}
              aria-label={t(M.askComment)}
              checked={step.commentPrompt !== undefined}
              onCheckedChange={(on) =>
                onChange({ ...step, commentPrompt: on ? DEFAULT_COMMENT_PROMPT : undefined })
              }
            />
          }
        />
        {step.commentPrompt !== undefined && (
          <Input
            value={step.commentPrompt}
            onChange={(e) => onChange({ ...step, commentPrompt: e.target.value })}
            maxLength={200}
            placeholder={DEFAULT_COMMENT_PROMPT}
            className="h-8 text-sm"
          />
        )}
      </div>

      <Field label={t(M.branchOnRating)}>
        <div className="space-y-1.5">
          {step.paths.map((path) => {
            return (
              <div key={path.key} className="flex items-center gap-1.5 rounded-md border p-1.5">
                <span className="flex-1 truncate text-xs">{ratingLabel(path.key, path.label)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                  onClick={() => requestRemove(path)}
                >
                  {t(M.remove)}
                </Button>
              </div>
            )
          })}
        </div>
        {unwired.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs">
                <PlusIcon className="size-3.5" /> {t(M.addRatingPath)}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {unwired.map((key) => (
                <DropdownMenuItem key={key} onClick={() => addPath(key)}>
                  {ratingLabel(key, RATING_LABELS[key])}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <p className="mt-1 text-[11px] text-muted-foreground">{t(M.ratingHint)}</p>
      </Field>

      {confirmDialog}
    </div>
  )
}
