/**
 * The step palette: shown in the inspector when a "+" connector is active.
 * Search filters by label. Groups are Send, Collect, Logic, and Actions;
 * each icon uses the same tone as that step's card.
 */
import { useState, type ComponentType } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { ClockIcon, FunnelIcon, MagnifyingGlassIcon, ShareIcon } from '@heroicons/react/24/outline'
import { MENU_LABEL, MENU_ROW } from '@/components/ui/menu'
import { ACTION_ICONS, BLOCK_ICONS, STEP_TILE } from '../step-visuals'
import { ACTION_TONE, type Tone } from '../step-content'
import { CARD_MESSAGES } from '../step-content'
import { workflowSubject } from '@/lib/shared/workflow-trigger-types'
import {
  ACTION_MESSAGES,
  BLOCK_STEP_MESSAGES,
  COLLECT_BLOCK_KINDS,
  PARKING_BLOCK_KINDS,
  SEND_BLOCK_KINDS,
  type ActionType,
  type BlockStepKind,
  type TreeStep,
  type WorkflowClassValue,
  actionTypesForTrigger,
} from '../../workflow-graph'

interface PaletteItem {
  label: string
  /** The English name, so a search in English still finds the step. */
  english: string
  icon: ComponentType<{ className?: string }>
  tone: Tone
  onSelect: () => void
  disabled?: boolean
  reason?: string
}

export function StepPalette({
  onInsert,
  workflowClass = 'customer_facing',
  triggerType = '',
}: {
  onInsert: (kind: TreeStep['kind'], actionType?: ActionType) => void
  workflowClass?: WorkflowClassValue
  /** A status trigger's workflow is a line of actions: no blocks or logic. */
  triggerType?: string
}) {
  const intl = useIntl()
  const [query, setQuery] = useState('')
  const named = (message: MessageDescriptor) => ({
    label: intl.formatMessage(message),
    english: String(message.defaultMessage),
  })
  const status = workflowSubject(triggerType) === 'status'

  const blockItem = (kind: BlockStepKind): PaletteItem => {
    const parkingBlocked = workflowClass !== 'customer_facing' && PARKING_BLOCK_KINDS.has(kind)
    return {
      ...named(BLOCK_STEP_MESSAGES[kind]),
      icon: BLOCK_ICONS[kind],
      tone: 'pink',
      onSelect: () => {
        if (!parkingBlocked) onInsert(kind)
      },
      disabled: parkingBlocked,
      reason: parkingBlocked
        ? intl.formatMessage({
            id: 'automation.workflows.palette.parkingBlocked',
            defaultMessage:
              "Customer-facing workflows only: a background run can't wait for the reply",
          })
        : undefined,
    }
  }
  const send: PaletteItem[] = SEND_BLOCK_KINDS.map(blockItem)
  const collect: PaletteItem[] = COLLECT_BLOCK_KINDS.map(blockItem)
  const logic: PaletteItem[] = [
    {
      ...named(CARD_MESSAGES.condition),
      icon: FunnelIcon,
      tone: 'violet',
      onSelect: () => onInsert('condition'),
    },
    {
      ...named({
        id: 'admin.automation.builder.palette.branch',
        defaultMessage: 'Branch into paths',
      }),
      icon: ShareIcon,
      tone: 'violet',
      onSelect: () => onInsert('branch'),
    },
    {
      ...named(CARD_MESSAGES.wait),
      icon: ClockIcon,
      tone: 'amber',
      onSelect: () => onInsert('wait'),
    },
  ]
  const actions: PaletteItem[] = actionTypesForTrigger(triggerType).map((type) => ({
    ...named(ACTION_MESSAGES[type]),
    icon: ACTION_ICONS[type],
    tone: ACTION_TONE[type],
    onSelect: () => onInsert('action', type),
  }))

  const q = query.trim().toLowerCase()
  const matches = (item: PaletteItem) =>
    !q || item.label.toLowerCase().includes(q) || item.english.toLowerCase().includes(q)
  const groups = [
    {
      label: intl.formatMessage({
        id: 'admin.automation.builder.palette.send',
        defaultMessage: 'Send',
      }),
      items: status ? [] : send.filter(matches),
    },
    {
      label: intl.formatMessage({
        id: 'admin.automation.builder.palette.collect',
        defaultMessage: 'Collect',
      }),
      items: status ? [] : collect.filter(matches),
    },
    {
      label: intl.formatMessage({
        id: 'admin.automation.builder.palette.logic',
        defaultMessage: 'Logic',
      }),
      items: status ? [] : logic.filter(matches),
    },
    {
      label: intl.formatMessage({
        id: 'admin.automation.builder.palette.actions',
        defaultMessage: 'Actions',
      }),
      items: actions.filter(matches),
    },
  ].filter((g) => g.items.length > 0)
  const searchLabel = intl.formatMessage({
    id: 'admin.automation.builder.palette.search',
    defaultMessage: 'Search steps',
  })

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="relative">
        <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 start-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={intl.formatMessage({
            id: 'admin.automation.builder.palette.searchPlaceholder',
            defaultMessage: 'Search steps…',
          })}
          aria-label={searchLabel}
          className="w-full rounded-md border border-input bg-secondary py-1.5 pe-2.5 ps-8 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        />
      </div>
      {groups.length === 0 ? (
        <p className="px-1 text-xs text-muted-foreground">
          {intl.formatMessage(
            {
              id: 'admin.automation.builder.palette.noMatch',
              defaultMessage: 'No steps match “{query}”.',
            },
            { query }
          )}
        </p>
      ) : (
        groups.map((group) => (
          <PaletteGroup key={group.label} label={group.label} items={group.items} />
        ))
      )}
    </div>
  )
}

function PaletteGroup({ label, items }: { label: string; items: PaletteItem[] }) {
  return (
    <div>
      <div className={`mb-1 px-1 ${MENU_LABEL}`}>{label}</div>
      <div className="space-y-0.5">
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            onClick={item.onSelect}
            disabled={item.disabled}
            title={item.reason}
            className={`${MENU_ROW} w-full text-start hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-50`}
          >
            <span
              className={`flex size-6 shrink-0 items-center justify-center rounded-md ${STEP_TILE}`}
            >
              <item.icon className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              {item.label}
              {item.reason && (
                <span className="mt-0.5 block text-[11px] text-muted-foreground">
                  {item.reason}
                </span>
              )}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
