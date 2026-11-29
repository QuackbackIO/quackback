// @vitest-environment happy-dom
/**
 * The article fields carry the language their text is written in, so an
 * Arabic version reads right to left in the editor whatever the admin's own
 * language is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { useForm } from 'react-hook-form'

vi.mock('@/components/ui/rich-text-editor', () => ({
  RichTextEditor: () => <div contentEditable aria-label="Article body" />,
}))
vi.mock('@/lib/client/hooks/use-image-upload', () => ({
  useImageUpload: () => ({ upload: vi.fn() }),
}))

import { Form } from '@/components/ui/form'
import { HelpCenterFormFields } from '../help-center-form-fields'

function Fields({ locale }: { locale?: string }) {
  const form = useForm({ defaultValues: { title: 'Title', description: '', content: '' } })
  return (
    <Form {...form}>
      <HelpCenterFormFields
        form={form}
        contentJson={null}
        onContentChange={() => {}}
        showDescription
        locale={locale}
      />
    </Form>
  )
}

/** The element holding the fields: the closest one that names a direction. */
const fieldsOf = () => screen.getByLabelText('Article body').closest('[dir]')

afterEach(cleanup)

describe('the article fields', () => {
  it('read right to left in Arabic', () => {
    render(<Fields locale="ar" />)
    expect(fieldsOf()?.getAttribute('dir')).toBe('rtl')
    expect(fieldsOf()?.getAttribute('lang')).toBe('ar')
  })

  it('read left to right in Brazilian Portuguese, with its region', () => {
    render(<Fields locale="pt-br" />)
    expect(fieldsOf()?.getAttribute('dir')).toBe('ltr')
    expect(fieldsOf()?.getAttribute('lang')).toBe('pt-br')
  })

  it('follow the page when no language is given', () => {
    render(<Fields />)
    expect(fieldsOf()).toBeNull()
  })
})
