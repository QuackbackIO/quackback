/**
 * The page a rating link in an email opens (/csat).
 *
 * Opening it writes nothing: security scanners follow every link in an email,
 * and some run the page's scripts, so the rating is sent only when the person
 * presses "Send rating". The emailed choice arrives already selected and
 * named, so that is the one press a person makes. The rating is banked
 * first and the comment is offered after, so leaving at the comment box never
 * loses the rating. The link can change the rating later, and the page says
 * so when it opens on a rated conversation.
 */
import { useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { CheckCircleIcon, ClockIcon, LinkIcon, ArrowPathIcon } from '@heroicons/react/24/outline'
import { recordCsatViaTokenFn } from '@/lib/server/functions/csat-email'
import { CSAT_FACES } from '@/lib/shared/db-types'
import { cn } from '@/lib/shared/utils'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Written } from '@/components/shared/written'

export type CsatPageView =
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'open' }
  | { kind: 'ready'; rating: number | null; comment: string | null }

const RATING_WORDS: MessageDescriptor[] = [
  { id: 'ratingPage.rating.veryBad', defaultMessage: 'Very bad' },
  { id: 'ratingPage.rating.bad', defaultMessage: 'Bad' },
  { id: 'ratingPage.rating.okay', defaultMessage: 'Okay' },
  { id: 'ratingPage.rating.good', defaultMessage: 'Good' },
  { id: 'ratingPage.rating.great', defaultMessage: 'Great' },
]

function useRatingName() {
  const intl = useIntl()
  return (rating: number) =>
    `${CSAT_FACES[rating - 1]} ${intl.formatMessage(RATING_WORDS[rating - 1]!)}`
}

export function CsatRatingPage({
  view,
  token,
  linkedRating,
  workspaceName,
  logoUrl,
}: {
  view: CsatPageView
  token: string | undefined
  linkedRating: number | undefined
  workspaceName: string
  logoUrl: string | null
}) {
  return (
    // A visitor page: what people wrote reads in its own direction (the
    // data-visitor rule in globals.css).
    <main
      data-visitor=""
      className="flex min-h-screen flex-col items-center bg-muted/40 px-4 py-10 sm:justify-center"
    >
      <div className="w-full max-w-md">
        <header className="mb-5 flex items-center justify-center gap-2.5">
          {logoUrl ? (
            <img src={logoUrl} alt="" className="h-8 w-8 rounded-lg object-cover" />
          ) : null}
          <Written className="text-base font-semibold text-foreground">{workspaceName}</Written>
        </header>
        <div className="rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
          {view.kind === 'ready' && token ? (
            <RatingFlow
              token={token}
              linkedRating={linkedRating}
              stored={view.rating}
              storedComment={view.comment}
              workspaceName={workspaceName}
            />
          ) : view.kind === 'open' ? (
            <Reopened />
          ) : view.kind === 'missing' ? (
            <Notice
              icon={<LinkIcon className="h-6 w-6" />}
              title={
                <FormattedMessage
                  id="ratingPage.missingTitle"
                  defaultMessage="This link is incomplete"
                />
              }
              body={
                <FormattedMessage
                  id="ratingPage.missingBody"
                  defaultMessage="Open the rating link from your email again."
                />
              }
            />
          ) : (
            <Notice
              icon={<ClockIcon className="h-6 w-6" />}
              title={
                <FormattedMessage
                  id="ratingPage.expiredTitle"
                  defaultMessage="This link has expired"
                />
              }
              body={
                <FormattedMessage
                  id="ratingPage.expiredBody"
                  defaultMessage="If there is anything else, reply to the email and we will pick it up."
                />
              }
            />
          )}
        </div>
      </div>
    </main>
  )
}

function Notice({ icon, title, body }: { icon: ReactNode; title: ReactNode; body: ReactNode }) {
  return (
    <div className="space-y-3 text-center">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
        {icon}
      </div>
      <h1 className="text-xl font-semibold text-foreground">{title}</h1>
      <p className="text-sm text-muted-foreground">{body}</p>
    </div>
  )
}

function Reopened() {
  return (
    <Notice
      icon={<ArrowPathIcon className="h-6 w-6" />}
      title={
        <FormattedMessage
          id="ratingPage.reopenedTitle"
          defaultMessage="This conversation is open again"
        />
      }
      body={
        <FormattedMessage
          id="ratingPage.reopenedBody"
          defaultMessage="You can rate it once it has been resolved."
        />
      }
    />
  )
}

type Phase = 'pick' | 'thanks' | 'open' | 'expired'

function RatingFlow({
  token,
  linkedRating,
  stored,
  storedComment,
  workspaceName,
}: {
  token: string
  linkedRating: number | undefined
  stored: number | null
  storedComment: string | null
  workspaceName: string
}) {
  // A rated conversation opens on its thank-you view, unless the link names
  // another rating: that is someone changing their mind.
  const changing = stored !== null && linkedRating !== undefined && linkedRating !== stored
  const [phase, setPhase] = useState<Phase>(stored !== null && !changing ? 'thanks' : 'pick')
  const [rating, setRating] = useState<number | null>(stored)
  const [selected, setSelected] = useState<number | null>(linkedRating ?? stored)
  const [savedComment, setSavedComment] = useState<string | null>(storedComment)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const send = async (next: number | undefined, comment?: string): Promise<boolean> => {
    setBusy(true)
    setFailed(false)
    try {
      const result = await recordCsatViaTokenFn({ data: { token, rating: next, comment } })
      if (result.success) return true
      if (result.error === 'open') setPhase('open')
      else if (result.error === 'invalid') setPhase('expired')
      else setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
    return false
  }

  if (phase === 'open') return <Reopened />
  if (phase === 'expired') {
    return (
      <Notice
        icon={<ClockIcon className="h-6 w-6" />}
        title={
          <FormattedMessage id="ratingPage.expiredTitle" defaultMessage="This link has expired" />
        }
        body={
          <FormattedMessage
            id="ratingPage.expiredBody"
            defaultMessage="If there is anything else, reply to the email and we will pick it up."
          />
        }
      />
    )
  }
  if (phase === 'thanks' && rating !== null) {
    return (
      <Thanks
        token={token}
        rating={rating}
        savedComment={savedComment}
        busy={busy}
        failed={failed}
        onComment={async (text) => {
          if (await send(undefined, text)) setSavedComment(text)
        }}
        onChange={() => {
          setSelected(rating)
          setFailed(false)
          setPhase('pick')
        }}
      />
    )
  }
  return (
    <Pick
      token={token}
      selected={selected}
      previous={rating}
      busy={busy}
      failed={failed}
      workspaceName={workspaceName}
      onSelect={setSelected}
      onSend={async () => {
        if (selected === null) return
        if (await send(selected)) {
          setRating(selected)
          setPhase('thanks')
        }
      }}
    />
  )
}

function Pick({
  token,
  selected,
  previous,
  busy,
  failed,
  workspaceName,
  onSelect,
  onSend,
}: {
  token: string
  selected: number | null
  previous: number | null
  busy: boolean
  failed: boolean
  workspaceName: string
  onSelect: (rating: number) => void
  onSend: () => void
}) {
  const intl = useIntl()
  const ratingName = useRatingName()
  return (
    // A press before the page has loaded its script (or with scripts off)
    // submits natively: a GET back to this same link with the chosen rating,
    // which shows the page again and records nothing.
    <form
      method="get"
      action="/csat"
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault()
        onSend()
      }}
    >
      <input type="hidden" name="token" value={token} />
      <div className="space-y-1.5 text-center">
        <h1 className="text-xl font-semibold text-foreground">
          <FormattedMessage id="ratingPage.heading" defaultMessage="How did we do?" />
        </h1>
        <p className="text-sm text-muted-foreground">
          {previous !== null ? (
            <FormattedMessage
              id="ratingPage.previous"
              defaultMessage="You rated this {rating} earlier. Pick again to change it."
              values={{ rating: ratingName(previous) }}
            />
          ) : (
            <FormattedMessage
              id="ratingPage.intro"
              defaultMessage="Rate your conversation with {workspace}."
              values={{ workspace: <Written>{workspaceName}</Written> }}
            />
          )}
        </p>
      </div>

      <fieldset>
        <legend className="sr-only">
          <FormattedMessage id="ratingPage.legend" defaultMessage="Your rating" />
        </legend>
        {/* A list on a phone, so a long word in any language never breaks; a row of five from sm up. */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
          {CSAT_FACES.map((face, i) => {
            const value = i + 1
            const checked = selected === value
            return (
              <label
                key={face}
                className={cn(
                  'flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-4 py-2 transition-colors sm:min-h-[76px] sm:flex-col sm:justify-start sm:gap-1 sm:px-1 sm:py-2.5 sm:text-center',
                  'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50',
                  checked
                    ? 'border-primary bg-primary/10 font-semibold text-foreground ring-1 ring-primary'
                    : 'border-border bg-background font-medium text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                )}
              >
                <input
                  type="radio"
                  name="rating"
                  value={value}
                  checked={checked}
                  onChange={() => onSelect(value)}
                  className="sr-only"
                />
                <span aria-hidden="true" className="text-2xl leading-none sm:text-[28px]">
                  {face}
                </span>
                <span className="text-sm leading-tight sm:text-xs">
                  {intl.formatMessage(RATING_WORDS[i]!)}
                </span>
              </label>
            )
          })}
        </div>
      </fieldset>

      {failed && <ErrorLine />}

      <Button type="submit" size="lg" className="w-full" disabled={selected === null || busy}>
        {busy ? (
          <FormattedMessage id="ratingPage.sending" defaultMessage="Sending…" />
        ) : previous !== null ? (
          <FormattedMessage id="ratingPage.update" defaultMessage="Update rating" />
        ) : (
          <FormattedMessage id="ratingPage.send" defaultMessage="Send rating" />
        )}
      </Button>
    </form>
  )
}

function Thanks({
  token,
  rating,
  savedComment,
  busy,
  failed,
  onComment,
  onChange,
}: {
  token: string
  rating: number
  savedComment: string | null
  busy: boolean
  failed: boolean
  onComment: (text: string) => void
  onChange: () => void
}) {
  const intl = useIntl()
  const ratingName = useRatingName()
  const [draft, setDraft] = useState('')
  const [justSaved, setJustSaved] = useState(false)
  return (
    <div className="space-y-6">
      <div className="space-y-3 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary-ink">
          <CheckCircleIcon className="h-7 w-7" />
        </div>
        <h1 className="text-xl font-semibold text-foreground">
          <FormattedMessage id="ratingPage.thanksTitle" defaultMessage="Thanks for your rating" />
        </h1>
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="ratingPage.thanksBody"
            defaultMessage="You rated this conversation {rating}."
            values={{ rating: <strong className="text-foreground">{ratingName(rating)}</strong> }}
          />
        </p>
      </div>

      {savedComment ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            <FormattedMessage id="ratingPage.yourComment" defaultMessage="Your comment" />
          </p>
          <blockquote className="whitespace-pre-wrap rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">
            {savedComment}
          </blockquote>
          {justSaved && (
            <p role="status" className="text-sm text-muted-foreground">
              <FormattedMessage
                id="ratingPage.commentSaved"
                defaultMessage="Thanks, your comment has been added."
              />
            </p>
          )}
        </div>
      ) : (
        <form
          method="get"
          action="/csat"
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault()
            const text = draft.trim()
            if (!text) return
            await onComment(text)
            setJustSaved(true)
          }}
        >
          <input type="hidden" name="token" value={token} />
          {/* A native submit reloads this link. The comment box has no name, so
              its text never goes into the URL (history, logs, Referer). */}
          <input type="hidden" name="rating" value={rating} />
          <label htmlFor="csat-comment" className="block text-sm font-medium text-foreground">
            <FormattedMessage
              id="ratingPage.commentLabel"
              defaultMessage="Anything to add? (optional)"
            />
          </label>
          <Textarea
            id="csat-comment"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={2000}
            dir="auto"
            placeholder={intl.formatMessage({
              id: 'ratingPage.commentPlaceholder',
              defaultMessage: 'What went well, or what could we do better?',
            })}
            className="typed-field min-h-24"
          />
          {failed && <ErrorLine />}
          <Button
            type="submit"
            variant="outline"
            className="w-full"
            disabled={!draft.trim() || busy}
          >
            {busy ? (
              <FormattedMessage id="ratingPage.sending" defaultMessage="Sending…" />
            ) : (
              <FormattedMessage id="ratingPage.sendComment" defaultMessage="Send comment" />
            )}
          </Button>
        </form>
      )}

      <div className="text-center">
        <button
          type="button"
          onClick={onChange}
          className="text-sm font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          <FormattedMessage id="ratingPage.change" defaultMessage="Change your rating" />
        </button>
      </div>
    </div>
  )
}

function ErrorLine() {
  return (
    <p role="alert" className="text-center text-sm text-destructive">
      <FormattedMessage
        id="ratingPage.error"
        defaultMessage="Something went wrong. Please try again."
      />
    </p>
  )
}
