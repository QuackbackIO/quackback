import { useId } from 'react'
import { FormattedMessage } from 'react-intl'
import { Button } from '@/components/ui/button'
import { SetupCheckCircleIcon } from './setup-icons'
import type { OnboardingOutcome } from '@/lib/shared/db-types'
import { cn } from '@/lib/shared/utils'

const options = [
  {
    id: 'product_feedback',
    label: 'Feedback & roadmap',
    description: 'Collect ideas and votes',
    icon: 'feedback',
  },
  {
    id: 'customer_support',
    label: 'Support inbox',
    description: 'Live chat and email',
    icon: 'support',
  },
  {
    id: 'help_center',
    label: 'Help center',
    description: 'Searchable help articles',
    icon: 'guide',
  },
  {
    id: 'status_page',
    label: 'Status page',
    description: 'Updates when things break',
    icon: 'status',
  },
] as const

export function GoalSelector({
  goals,
  onGoalsChange,
  disabled,
  managed = false,
  required = false,
}: {
  goals: OnboardingOutcome[]
  onGoalsChange: (goals: OnboardingOutcome[]) => void
  disabled?: boolean
  /** A config file sets the goals: show its picks, read-only. */
  managed?: boolean
  /** The form tried to continue: an empty pick is now a problem to say. */
  required?: boolean
}) {
  const locked = disabled || managed
  const hintId = useId()
  const plansId = useId()
  const missing = required && !managed && goals.length === 0
  return (
    <fieldset disabled={locked} aria-describedby={`${hintId} ${plansId}`} className="min-w-0">
      {/* The legend floats so the hint can sit beside it while staying out of
          the group's name: the hint describes the group rather than naming it. */}
      <legend className="float-start me-2 mb-3 text-sm font-medium">
        <FormattedMessage
          id="onboarding.goals.modulesTitle"
          defaultMessage="Which modules do you want?"
        />
      </legend>
      <p id={hintId} className="mb-3 text-xs leading-5 text-muted-foreground">
        {managed ? (
          <FormattedMessage
            id="onboarding.goals.managed"
            defaultMessage="Set by your config file"
          />
        ) : missing ? (
          // Only this state is announced: it is the one that stops the step.
          <span role="alert" className="font-medium text-destructive">
            <FormattedMessage id="onboarding.goals.pickOne" defaultMessage="Pick at least one" />
          </span>
        ) : (
          <FormattedMessage id="onboarding.goals.pickAny" defaultMessage="Pick any" />
        )}
      </p>
      <div className="clear-both grid gap-3 sm:grid-cols-2">
        {options.map(({ id, label, description, icon }) => {
          const picked = goals.includes(id)
          return (
            <Button
              key={id}
              type="button"
              variant="outline"
              disabled={locked}
              aria-pressed={picked}
              aria-labelledby={`goal-${id}-label`}
              aria-describedby={`goal-${id}-description`}
              className={cn(
                'group relative h-auto flex-col items-start justify-start gap-1.5 whitespace-normal rounded-[14px]! p-4 text-start focus-visible:ring-ring',
                // Picked wins over hover, so the tile just clicked never looks unpicked.
                picked && 'border-foreground bg-muted hover:border-foreground hover:bg-muted',
                managed && picked && 'disabled:opacity-100'
              )}
              onClick={() =>
                onGoalsChange(picked ? goals.filter((goal) => goal !== id) : [...goals, id])
              }
            >
              <span className="flex w-full items-start gap-2.5">
                <img
                  alt=""
                  src={`/illustrations/${icon}.svg`}
                  className="h-6 w-7 shrink-0 motion-safe:transition-transform group-aria-pressed:-rotate-6"
                />
                <span id={`goal-${id}-label`} className="font-semibold">
                  <FormattedMessage id={`onboarding.goals.${id}`} defaultMessage={label} />
                </span>
                {picked ? (
                  <SetupCheckCircleIcon
                    className="ms-auto size-5 shrink-0 motion-safe:animate-in motion-safe:zoom-in-50"
                    aria-hidden="true"
                  />
                ) : null}
              </span>
              <span
                id={`goal-${id}-description`}
                className="text-[13px] leading-snug font-normal text-pretty text-muted-foreground"
              >
                <FormattedMessage
                  id={`onboarding.goals.${id}.description`}
                  defaultMessage={description}
                />
              </span>
            </Button>
          )
        })}
      </div>
      <div className="mt-3 flex flex-col gap-1 text-xs text-muted-foreground">
        <p id={plansId} className="text-foreground">
          <FormattedMessage
            id="onboarding.goals.ownSteps"
            defaultMessage="Each one you add gets its own steps in your launch plan."
          />
        </p>
        {managed ? null : (
          <p>
            <FormattedMessage
              id="onboarding.goals.addLater"
              defaultMessage="You can add or remove these later in Settings."
            />
          </p>
        )}
      </div>
    </fieldset>
  )
}
