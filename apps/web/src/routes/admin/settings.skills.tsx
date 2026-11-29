import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { SKILLS_MESSAGES } from '../../components/admin/automation/skills-messages'
import { toast } from 'sonner'
import { BookOpenIcon } from '@heroicons/react/24/outline'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { EmptyState } from '@/components/shared/empty-state'
import { NewButton } from '@/components/shared/new-button'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { DefaultErrorPage } from '@/components/shared/error-page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { skillQueries } from '@/lib/client/queries/assistant-skills'
import {
  useCreateSkill,
  useDeleteSkill,
  useUpdateSkill,
} from '@/lib/client/mutations/assistant-skills'
import {
  SKILL_INSTRUCTIONS_MAX_LENGTH,
  SKILL_NAME_MAX_LENGTH,
  SKILL_WHEN_TO_USE_MAX_LENGTH,
  skillInputSchema,
  type SkillDTO,
} from '@/lib/shared/assistant/skills'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { adminPageHead } from '@/lib/client/admin-head'
import { errorText } from '@/lib/client/error-text'
import { seedAdminAreas } from '@/lib/shared/i18n'

/** What to fix in the skill form, by the first field the check refused. */
function skillIssueText(intl: IntlShape, field: PropertyKey | undefined): string {
  if (field === 'name') {
    return intl.formatMessage(SKILLS_MESSAGES.nameInvalid, { max: SKILL_NAME_MAX_LENGTH })
  }
  if (field === 'whenToUse') {
    return intl.formatMessage(SKILLS_MESSAGES.whenToUseInvalid, {
      max: SKILL_WHEN_TO_USE_MAX_LENGTH,
    })
  }
  if (field === 'instructions') {
    return intl.formatMessage(SKILLS_MESSAGES.instructionsInvalid, {
      max: SKILL_INSTRUCTIONS_MAX_LENGTH,
    })
  }
  return intl.formatMessage(SKILLS_MESSAGES.invalid)
}

export const Route = createFileRoute('/admin/settings/skills')({
  head: adminPageHead('Skills settings'),
  beforeLoad: ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/skills')
  },
  loader: async ({ context }) => {
    await context.queryClient.ensureQueryData(skillQueries.list())
    return seedAdminAreas(context.personLocale, 'adminAutomation')
  },
  errorComponent: ({ error, reset }) => (
    <DefaultErrorPage error={error} reset={reset} fullPage={false} />
  ),
  component: SkillsPage,
})

function SkillsPage() {
  const intl = useIntl()
  const list = useQuery(skillQueries.list())
  const create = useCreateSkill()
  const update = useUpdateSkill()
  const toggle = useUpdateSkill({ autosave: true })
  const remove = useDeleteSkill()
  const [editor, setEditor] = useState<Partial<SkillDTO> | 'new' | null>(null)
  const [deleting, setDeleting] = useState<SkillDTO | null>(null)
  const [name, setName] = useState('')
  const [whenToUse, setWhenToUse] = useState('')
  const [instructions, setInstructions] = useState('')
  const [agent, setAgent] = useState(false)
  const [copilot, setCopilot] = useState(false)
  const [enabled, setEnabled] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const openNew = () => {
    setEditor('new')
    setName('')
    setWhenToUse('')
    setInstructions('')
    setAgent(false)
    setCopilot(false)
    setEnabled(true)
    setError(null)
  }

  const openEdit = (skill: SkillDTO) => {
    setEditor(skill)
    setName(skill.name)
    setWhenToUse(skill.whenToUse)
    setInstructions(skill.instructions)
    setAgent(skill.assignments.agent)
    setCopilot(skill.assignments.copilot)
    setEnabled(skill.enabled)
    setError(null)
  }

  const save = () => {
    const parsed = skillInputSchema.safeParse({
      name,
      whenToUse,
      instructions,
      assignments: { agent, copilot },
      enabled,
    })
    if (!parsed.success) {
      setError(skillIssueText(intl, parsed.error.issues[0]?.path[0]))
      return
    }
    if (editor === 'new') {
      create.mutate(parsed.data, {
        onSuccess: () => {
          setEditor(null)
          toast.success(intl.formatMessage(SKILLS_MESSAGES.skillAdded))
        },
        onError: (err) =>
          setError(errorText(err, intl.formatMessage(SKILLS_MESSAGES.couldNotSave))),
      })
      return
    }
    if (editor && editor.id) {
      update.mutate(
        { id: editor.id, ...parsed.data },
        {
          onSuccess: () => {
            setEditor(null)
            toast.success(intl.formatMessage(SKILLS_MESSAGES.skillSaved))
          },
          onError: (err) =>
            setError(errorText(err, intl.formatMessage(SKILLS_MESSAGES.couldNotSave))),
        }
      )
    }
  }

  const skills = list.data?.skills ?? []

  const newButton = (
    <NewButton noun="skill" onClick={openNew}>
      {intl.formatMessage(SKILLS_MESSAGES.add)}
    </NewButton>
  )

  return (
    <SettingsPage
      page="/admin/settings/skills"
      description={intl.formatMessage(SKILLS_MESSAGES.description)}
      actions={newButton}
    >
      {list.isPending ? (
        <p className="text-sm text-muted-foreground">
          {intl.formatMessage(SKILLS_MESSAGES.loading)}
        </p>
      ) : list.isError ? (
        <p className="text-sm text-destructive">{intl.formatMessage(SKILLS_MESSAGES.loadError)}</p>
      ) : (
        <SettingsCard flush={skills.length === 0}>
          {skills.length === 0 ? (
            <EmptyState
              size="compact"
              icon={BookOpenIcon}
              title={intl.formatMessage(SKILLS_MESSAGES.title)}
              description={intl.formatMessage(SKILLS_MESSAGES.empty)}
            />
          ) : (
            <SettingRows>
              {skills.map((skill) => (
                <SettingRow
                  key={skill.id}
                  label={<span dir="auto">{skill.name}</span>}
                  description={<span dir="auto">{skill.whenToUse}</span>}
                  htmlFor={`skill-enabled-${skill.id}`}
                  control={
                    <>
                      {skill.assignments.agent && (
                        <Badge size="sm">
                          <FormattedMessage {...SKILLS_MESSAGES.agent} />
                        </Badge>
                      )}
                      {skill.assignments.copilot && (
                        <Badge size="sm">
                          <FormattedMessage {...SKILLS_MESSAGES.copilot} />
                        </Badge>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => openEdit(skill)}
                      >
                        {intl.formatMessage(SKILLS_MESSAGES.edit)}
                      </Button>
                      <Switch
                        id={`skill-enabled-${skill.id}`}
                        checked={skill.enabled}
                        onCheckedChange={(checked) =>
                          toggle.mutate({
                            id: skill.id,
                            name: skill.name,
                            whenToUse: skill.whenToUse,
                            instructions: skill.instructions,
                            assignments: skill.assignments,
                            enabled: checked,
                          })
                        }
                      />
                    </>
                  }
                />
              ))}
            </SettingRows>
          )}
        </SettingsCard>
      )}

      <Dialog open={editor !== null} onOpenChange={(open) => !open && setEditor(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editor === 'new'
                ? intl.formatMessage(SKILLS_MESSAGES.new)
                : intl.formatMessage(SKILLS_MESSAGES.editorEdit)}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="skill-name">
                <FormattedMessage {...SKILLS_MESSAGES.name} />
              </Label>
              <Input id="skill-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="skill-when">
                <FormattedMessage {...SKILLS_MESSAGES.whenToUse} />
              </Label>
              <Input
                id="skill-when"
                value={whenToUse}
                onChange={(e) => setWhenToUse(e.target.value)}
              />
              <p className="text-[11.5px] text-muted-foreground">
                {intl.formatMessage(SKILLS_MESSAGES.whenHint)}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="skill-body">
                <FormattedMessage {...SKILLS_MESSAGES.instructions} />
              </Label>
              <Textarea
                id="skill-body"
                className="font-mono text-xs leading-relaxed"
                rows={8}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
              />
              <p className="text-[11.5px] text-muted-foreground">
                {intl.formatMessage(SKILLS_MESSAGES.instructionsHint)}
              </p>
            </div>
            <div className="flex gap-2.5">
              <div className="flex flex-1 items-center justify-between rounded-lg border border-border px-3 py-2">
                <span id="skill-assign-agent" className="text-[13px] font-semibold">
                  <FormattedMessage {...SKILLS_MESSAGES.agent} />
                </span>
                <Switch
                  aria-labelledby="skill-assign-agent"
                  checked={agent}
                  onCheckedChange={setAgent}
                />
              </div>
              <div className="flex flex-1 items-center justify-between rounded-lg border border-border px-3 py-2">
                <span id="skill-assign-copilot" className="text-[13px] font-semibold">
                  <FormattedMessage {...SKILLS_MESSAGES.copilot} />
                </span>
                <Switch
                  aria-labelledby="skill-assign-copilot"
                  checked={copilot}
                  onCheckedChange={setCopilot}
                />
              </div>
            </div>
            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            {editor && editor !== 'new' && (
              <Button
                type="button"
                variant="outline"
                className="me-auto"
                onClick={() => setDeleting(editor as SkillDTO)}
              >
                <FormattedMessage {...SKILLS_MESSAGES.deleteSkill} />
              </Button>
            )}
            <Button type="button" variant="outline" onClick={() => setEditor(null)}>
              {intl.formatMessage(SKILLS_MESSAGES.cancel)}
            </Button>
            <Button type="button" onClick={save}>
              {editor === 'new' ? (
                <FormattedMessage {...SKILLS_MESSAGES.createSkill} />
              ) : (
                <FormattedMessage {...SKILLS_MESSAGES.saveChanges} />
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={intl.formatMessage(SKILLS_MESSAGES.deleteSkillTitle)}
        description={intl.formatMessage(SKILLS_MESSAGES.deleteDescription)}
        confirmLabel={intl.formatMessage(SKILLS_MESSAGES.deleteSkill)}
        variant="destructive"
        onConfirm={() => {
          if (!deleting) return
          remove.mutate(deleting.id, {
            onSuccess: () => {
              setDeleting(null)
              setEditor(null)
            },
            onError: () => toast.error(intl.formatMessage(SKILLS_MESSAGES.couldNotDelete)),
          })
        }}
      />
    </SettingsPage>
  )
}
