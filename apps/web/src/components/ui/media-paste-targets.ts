import type { EditorEvents, Range } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

// A file can finish uploading after the writer selects something else. Follow
// the original paste position through edits without adding placeholders to a draft.
export function createMediaPasteTargets() {
  const active = new Set<Range>()

  function map(tr: Transaction) {
    if (!tr.docChanged) return
    const inserted: Range | undefined = tr.getMeta('mediaPaste')
    let before = true
    for (const range of active) {
      // Several files can share a paste point and finish in any order.
      if (range === inserted) {
        before = false
        continue
      }
      if (range.from === inserted?.from && range.to === inserted.to) {
        // A block video may land outside the paragraph. Follow the actual
        // replacement so the other files stay on the right side of it.
        tr.mapping.maps[0].forEach((_oldStart, _oldEnd, start, end) => {
          range.from = range.to = before ? start : end
        })
        continue
      }
      const caret = range.from === range.to
      range.from = tr.mapping.map(range.from, caret ? -1 : 1)
      range.to = caret ? range.from : Math.max(range.from, tr.mapping.map(range.to, -1))
    }
  }

  return {
    onTransaction({ transaction, appendedTransactions }: EditorEvents['transaction']) {
      if (!active.size) return
      map(transaction)
      for (const tr of appendedTransactions) map(tr)
    },

    // Drops start at a point under the pointer, regardless of the current selection.
    capture(view: EditorView, position?: number) {
      const { selection, doc } = view.state
      const range = { from: position ?? selection.from, to: position ?? selection.to }
      const original = doc.slice(range.from, range.to)
      active.add(range)

      return {
        insert(node: Node) {
          if (view.isDestroyed || !active.has(range)) return
          const { state } = view
          const { from, to } = range
          // Replacing the original selection is safe only if that content is still there.
          const end = state.doc.slice(from, to).eq(original) ? to : from
          const tr = state.tr
          // Drops insert an unmarked node even when the pointer lands on the caret.
          if (
            position === undefined &&
            state.selection.from === from &&
            state.selection.to === end
          ) {
            tr.replaceSelectionWith(node)
          } else {
            tr.replaceRangeWith(from, end, node)
          }
          view.dispatch(tr.setMeta('mediaPaste', range))
        },
        release() {
          active.delete(range)
        },
      }
    },
    clear() {
      active.clear()
    },
  }
}
