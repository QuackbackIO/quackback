// @vitest-environment happy-dom
/**
 * The article fields carry the language their text is written in, so an
 * Arabic version reads right to left in the editor whatever the admin's own
 * language is. The admin's own words around them (the form error, the
 * toolbar) keep the page's direction.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { useForm } from 'react-hook-form'

vi.mock('@/components/ui/rich-text-editor', () => ({
  RichTextEditor: ({ lang, dir }: { lang?: string; dir?: string }) => (
    <div>
      <div contentEditable aria-label="Article body" lang={lang} dir={dir} />
      <div role="toolbar" aria-label="Formatting" />
    </div>
  ),
}))
vi.mock('@/lib/client/hooks/use-image-upload', () => ({
  useImageUpload: () => ({ upload: vi.fn() }),
}))

import { Form } from '@/components/ui/form'
import { HelpCenterFormFields } from '../help-center-form-fields'

function Fields({ locale, error }: { locale?: string; error?: string }) {
  const form = useForm({ defaultValues: { title: 'Title', description: '', content: '' } })
  return (
    <Form {...form}>
      <HelpCenterFormFields
        form={form}
        contentJson={null}
        onContentChange={() => {}}
        showDescription
        locale={locale}
        error={error}
      />
    </Form>
  )
}

const textFields = () => [
  screen.getByLabelText('Article title'),
  screen.getByLabelText('Page description'),
  screen.getByLabelText('Article body'),
]

afterEach(cleanup)

describe('the article fields', () => {
  it('read right to left in Arabic', () => {
    render(<Fields locale="ar" />)
    for (const field of textFields()) {
      expect(field.getAttribute('dir')).toBe('rtl')
      expect(field.getAttribute('lang')).toBe('ar')
    }
  })

  it('read left to right in Brazilian Portuguese, with its region', () => {
    render(<Fields locale="pt-br" />)
    for (const field of textFields()) {
      expect(field.getAttribute('dir')).toBe('ltr')
      expect(field.getAttribute('lang')).toBe('pt-br')
    }
  })

  it('leave the form error and the toolbar in the page direction', () => {
    render(<Fields locale="ar" error="Could not save the article" />)
    expect(screen.getByText('Could not save the article').closest('[dir]')).toBeNull()
    expect(screen.getByRole('toolbar').closest('[dir]')).toBeNull()
  })

  it('follow the page when no language is given', () => {
    render(<Fields />)
    for (const field of textFields()) expect(field.closest('[dir]')).toBeNull()
  })
})
