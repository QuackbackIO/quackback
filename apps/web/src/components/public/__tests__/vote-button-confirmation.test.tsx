// @vitest-environment happy-dom
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PostId } from '@quackback/ids'
import { renderInEnglish } from '@/test/english-intl'
import { VoteButton } from '../vote-button'

const vote = vi.hoisted(() => ({ confirm: () => {}, handleVote: vi.fn() }))
vi.mock('@/lib/client/hooks/use-post-vote', () => ({
  usePostVote: ({ onVoteConfirmed }: { onVoteConfirmed: () => void }) => {
    vote.confirm = onVoteConfirmed
    return { voteCount: 25, hasVoted: false, handleVote: vote.handleVote }
  },
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it.each([false, true])('waits for confirmation and honours reduced motion (%s)', (reduce) => {
  vi.stubGlobal('matchMedia', () => ({ matches: reduce }))
  renderInEnglish(<VoteButton postId={'post_1' as PostId} voteCount={25} />)
  const button = screen.getByTestId('vote-button')
  const animate = vi.fn()
  Object.defineProperty(button.querySelector('svg'), 'animate', { value: animate })
  fireEvent.click(button)
  expect(vote.handleVote).toHaveBeenCalledOnce()
  expect(animate).not.toHaveBeenCalled()
  vote.confirm()
  expect(animate).toHaveBeenCalledTimes(reduce ? 0 : 1)
})
