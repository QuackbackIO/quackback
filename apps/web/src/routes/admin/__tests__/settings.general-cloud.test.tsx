// @vitest-environment happy-dom
import { renderInEnglish } from '@/test/english-intl'
import '@testing-library/jest-dom/vitest'
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { WorkspaceIdentityCard } from '@/components/admin/settings/workspace-identity-card'

vi.mock('@/components/admin/settings/logo-uploader', () => ({
  LogoUploader: () => (
    <button type="button" aria-label="Change workspace logo">
      W
    </button>
  ),
}))

describe('cloud workspace identity on General', () => {
  it('keeps only name and logo — no URL controls or save button', () => {
    renderInEnglish(
      <WorkspaceIdentityCard
        workspaceName="Untitled workspace"
        managed={false}
        onWorkspaceNameChange={vi.fn()}
        maxLength={80}
      />
    )

    expect(screen.getByLabelText('Workspace name')).toBeInTheDocument()
    expect(screen.queryByLabelText('Workspace URL')).not.toBeInTheDocument()
    expect(screen.queryByText(/Preview:/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument()
  })
})
