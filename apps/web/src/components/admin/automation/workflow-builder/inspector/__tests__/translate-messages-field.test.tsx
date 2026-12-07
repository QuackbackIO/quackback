// @vitest-environment happy-dom
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { TranslateMessagesField } from '../translate-messages-field'
import type { TriggerSettingsDraft } from '../../use-workflow-builder'

afterEach(cleanup)

function Stateful({
  initial,
  onChange,
}: {
  initial: TriggerSettingsDraft
  onChange: (v: TriggerSettingsDraft) => void
}) {
  const [settings, setSettings] = useState(initial)
  return (
    <TranslateMessagesField
      triggerSettings={settings}
      onChangeTriggerSettings={(v) => {
        setSettings(v)
        onChange(v)
      }}
    />
  )
}

describe('TranslateMessagesField', () => {
  it('turns autoTranslate on, then drops it, keeping the other settings', () => {
    const onChange = vi.fn()
    renderInEnglish(<Stateful initial={{ channels: ['messenger'] }} onChange={onChange} />)
    const toggle = screen.getByRole('switch', {
      name: "Translate messages into the customer's language",
    })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(
      screen.getByText('AI translates messages and buttons. Teammates can still read the original.')
    ).toBeTruthy()

    fireEvent.click(toggle)
    expect(onChange).toHaveBeenLastCalledWith({ channels: ['messenger'], autoTranslate: true })

    fireEvent.click(toggle)
    expect(onChange).toHaveBeenLastCalledWith({ channels: ['messenger'] })
  })
})
