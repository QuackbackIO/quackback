/**
 * Saving on Settings > Languages. Every save answers with the whole page's
 * view, so saves run one after another and the last answer is the page.
 */
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { AUTOSAVE } from '@/lib/client/autosave'
import { languageSettingsQuery } from '@/lib/client/queries/language-settings'
import type { LanguageSettingsView } from '@/lib/shared/language-settings-view'

export function useLanguageSettings(): LanguageSettingsView {
  return useSuspenseQuery(languageSettingsQuery()).data
}

export function useSaveLanguages<V, R extends LanguageSettingsView>(
  save: (variables: V) => Promise<R>
) {
  const router = useRouter()
  const queryClient = useQueryClient()
  return useMutation({
    meta: AUTOSAVE,
    scope: { id: 'language-settings' },
    mutationFn: save,
    onSuccess: (view) => {
      // Other pages' settings and editors name the languages too; nothing
      // else of theirs is on screen, so they load again when next opened.
      for (const queryKey of [['settings'], ['changelog'], ['help-center']]) {
        void queryClient.invalidateQueries({ queryKey, refetchType: 'none' })
      }
      queryClient.setQueryData(languageSettingsQuery().queryKey, view)
      void router.invalidate()
    },
  })
}
