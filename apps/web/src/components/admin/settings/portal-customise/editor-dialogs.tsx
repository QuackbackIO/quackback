import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Button, buttonVariants } from '@/components/ui/button'
import { UpgradeModal } from '@/components/admin/upgrade'
import { useCanChangePlan } from '@/lib/client/hooks/use-permission'
import type { BrandAsset } from '@/lib/shared/theme/brand-import'
import { cn } from '@/lib/shared/utils'
import type { ImportedBrand } from './portal-draft'
import { conflictPartNames, type AssetCheck, type PortalEditor } from './use-portal-editor'

/**
 * The editor's four questions: leaving with unpublished changes, imported
 * brand assets to confirm before they go live, someone else's change to the
 * same settings, and a plan that lacks the Advanced CSS rules (any other plan
 * refusal opens the usual upgrade dialog).
 */
export function PortalEditorDialogs({
  editor,
  onPublishAssets,
}: {
  editor: PortalEditor
  /** Publish with `keep` confirmed and `drop` taken back out of the draft. */
  onPublishAssets: (keep: BrandAsset[], drop: BrandAsset[]) => void
}) {
  const intl = useIntl()
  const canChangePlan = useCanChangePlan()
  const { blocker, conflict, planRefusal, assetCheck } = editor
  const count = editor.changes.length
  return (
    <>
      <AlertDialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open && blocker.status === 'blocked') blocker.reset()
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <FormattedMessage
                id="admin.settings.portal.editorDialogs.leaveWithoutPublishing"
                defaultMessage="Leave without publishing?"
              />
            </AlertDialogTitle>
            <AlertDialogDescription>
              <FormattedMessage
                id="admin.settings.portal.editorDialogs.changesLost"
                defaultMessage="{count, plural, one {# change will be lost.} other {# changes will be lost.}}"
                values={{ count }}
              />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <FormattedMessage
                id="admin.settings.portal.editorDialogs.keepEditing"
                defaultMessage="Keep editing"
              />
            </AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => blocker.status === 'blocked' && blocker.proceed()}
            >
              <FormattedMessage
                id="admin.settings.portal.editorDialogs.discardAndLeave"
                defaultMessage="Discard and leave"
              />
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={assetCheck !== null}
        onOpenChange={(open) => {
          if (!open) editor.dismissAssetCheck()
        }}
      >
        {/* Mounted per check, so what was left out last time starts kept again. */}
        {assetCheck ? (
          <BrandAssetsContent
            key={assetCheck.assets.join(' ')}
            check={assetCheck}
            onPublish={onPublishAssets}
          />
        ) : null}
      </AlertDialog>

      <AlertDialog
        open={conflict !== null}
        onOpenChange={(open) => {
          if (!open) editor.dismissConflict()
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <FormattedMessage
                id="admin.settings.portal.editorDialogs.someoneElseChangedThese"
                defaultMessage="Someone else changed these settings"
              />
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  <FormattedMessage
                    id="admin.settings.portal.editorDialogs.theyPublishedAChange"
                    defaultMessage="They published a change while you were editing:"
                  />
                </p>
                <ul className="list-disc ps-5 text-foreground">
                  {conflictPartNames(intl, conflict?.parts ?? []).map((name) => (
                    <li key={name}>{name}</li>
                  ))}
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={editor.loadTheirs}>
              <FormattedMessage
                id="admin.settings.portal.editorDialogs.loadTheirs"
                defaultMessage="Load theirs"
              />
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void editor.keepMine()}>
              <FormattedMessage
                id="admin.settings.portal.editorDialogs.keepMine"
                defaultMessage="Keep mine"
              />
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={planRefusal?.customCss === true}
        onOpenChange={(open) => {
          if (!open) editor.dismissPlanRefusal()
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <FormattedMessage
                id="admin.settings.portal.editorDialogs.yourOwnCssRules"
                defaultMessage="Your own CSS rules need the Business plan"
              />
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  <FormattedMessage
                    id="admin.settings.portal.editorDialogs.customCssIsA"
                    defaultMessage="Custom CSS is a Business feature. Upgrade to Business to enable it."
                  />
                </p>
                <p>
                  <FormattedMessage
                    id="admin.settings.portal.editorDialogs.everythingElseCanGo"
                    defaultMessage="Everything else can go live now. Your rules stay in Advanced CSS, marked not live."
                  />
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {canChangePlan ? (
              <Button variant="outline" asChild>
                <Link
                  to="/admin/settings/billing"
                  search={{ checkout: undefined, billing_error: undefined }}
                >
                  <FormattedMessage
                    id="admin.settings.portal.editorDialogs.seeBusinessPlan"
                    defaultMessage="See Business plan"
                  />
                </Link>
              </Button>
            ) : null}
            <AlertDialogAction onClick={() => void editor.publishRest()}>
              <FormattedMessage
                id="admin.settings.portal.editorDialogs.publishTheRest"
                defaultMessage="Publish the rest"
              />
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {planRefusal && !planRefusal.customCss ? (
        <UpgradeModal
          open
          onOpenChange={(open) => {
            if (!open) editor.dismissPlanRefusal()
          }}
          description={planRefusal.description}
        />
      ) : null}
    </>
  )
}

/** What the confirmation calls each brand asset. */
function assetName(intl: IntlShape, asset: BrandAsset, brand: ImportedBrand): string {
  const family =
    asset === 'font'
      ? brand.siteFont?.family
      : asset === 'headingFont'
        ? brand.siteHeadingFont?.family
        : undefined
  return intl.formatMessage(
    {
      id: 'admin.settings.portal.editorDialogs.assetName',
      defaultMessage:
        '{asset, select, logo {Logo} icon {Icon} font {{hasFamily, select, yes {{family}, text font} other {Text font}}} other {{hasFamily, select, yes {{family}, headings font} other {Headings font}}}}',
    },
    { asset, hasFamily: family ? 'yes' : 'no', family: family ?? '' }
  )
}

/** A type specimen: the same two letters in every language, like a font menu shows. */
const TYPE_SPECIMEN = 'Aa'

/** The asset's picture: the logo or icon as found, or a letter pair for a font. */
function AssetThumb({ asset, brand }: { asset: BrandAsset; brand: ImportedBrand }) {
  const url = asset === 'logo' ? brand.logo?.url : asset === 'icon' ? brand.icon?.url : undefined
  return (
    <span
      aria-hidden="true"
      className="flex h-9 w-14 shrink-0 items-center justify-center rounded-md bg-muted/60"
    >
      {url ? (
        <img
          src={url}
          alt=""
          className={cn('object-contain', asset === 'logo' ? 'max-h-6 max-w-12' : 'size-6 rounded')}
        />
      ) : (
        <span className="text-sm font-medium text-foreground">{TYPE_SPECIMEN}</span>
      )}
    </span>
  )
}

/**
 * The question before imported brand assets go live: are they the brand's
 * own, or licensed to it? Each can be left out, which takes it back to what
 * the draft had before the import. Nothing is ticked for the person: the
 * confirm button is the confirmation.
 */
function BrandAssetsContent({
  check,
  onPublish,
}: {
  check: AssetCheck
  onPublish: (keep: BrandAsset[], drop: BrandAsset[]) => void
}) {
  const intl = useIntl()
  const [left, setLeft] = useState<BrandAsset[]>([])
  const keep = check.assets.filter((asset) => !left.includes(asset))
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>
          <FormattedMessage
            id="admin.settings.portal.editorDialogs.canYouUseThese"
            defaultMessage="Can you use these?"
          />
        </AlertDialogTitle>
        <AlertDialogDescription>
          <FormattedMessage
            id="admin.settings.portal.editorDialogs.cameFrom"
            defaultMessage="They came from {host}. Publish only what your brand owns or has a licence for."
            values={{ host: check.brand.host }}
          />
        </AlertDialogDescription>
      </AlertDialogHeader>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {check.assets.map((asset) => {
          const out = left.includes(asset)
          const name = assetName(intl, asset, check.brand)
          return (
            <li key={asset} className="flex items-center gap-3 px-3 py-2">
              <span className={cn('contents', out && '[&>*]:opacity-40')}>
                <AssetThumb asset={asset} brand={check.brand} />
              </span>
              <span
                className={cn(
                  'min-w-0 flex-1 text-sm',
                  out ? 'text-muted-foreground line-through' : 'text-foreground'
                )}
              >
                {name}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 shrink-0 px-2 text-xs text-muted-foreground"
                aria-label={intl.formatMessage(
                  {
                    id: 'admin.settings.portal.editorDialogs.assetToggle',
                    defaultMessage: '{out, select, yes {Put back {name}} other {Leave out {name}}}',
                  },
                  { out: out ? 'yes' : 'no', name }
                )}
                onClick={() =>
                  setLeft((all) => (out ? all.filter((a) => a !== asset) : [...all, asset]))
                }
              >
                {out
                  ? intl.formatMessage({
                      id: 'admin.settings.portal.editorDialogs.putBack',
                      defaultMessage: 'Put back',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.portal.editorDialogs.leaveOut',
                      defaultMessage: 'Leave out',
                    })}
              </Button>
            </li>
          )
        })}
      </ul>
      <AlertDialogFooter>
        <AlertDialogCancel>
          <FormattedMessage
            id="admin.settings.portal.editorDialogs.cancel"
            defaultMessage="Cancel"
          />
        </AlertDialogCancel>
        <AlertDialogAction onClick={() => onPublish(keep, left)}>
          {keep.length === 0
            ? intl.formatMessage({
                id: 'admin.settings.portal.editorDialogs.publishWithout',
                defaultMessage: 'Publish without them',
              })
            : intl.formatMessage({
                id: 'admin.settings.portal.editorDialogs.confirmPublish',
                defaultMessage: 'Confirm and publish',
              })}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  )
}
