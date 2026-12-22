import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PostReactions } from './PostReactions'

const request = vi.fn(async (_scope: string, path: string) => (path.endsWith('/comments') ? [] : { ok: true }))
vi.mock('./api', () => ({
  encoreKey: (scope: string) => [scope],
  jsonWrite: (method: string, data: unknown) => ({ method, body: JSON.stringify(data) }),
  previewRequest: (...args: [string, string]) => request(...args),
}))

it('likes, comments on and shares a post', async () => {
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  render(<QueryClientProvider client={new QueryClient()}>
    <PostReactions post={{ id: 'p1', like_count: 2 }} scope="s" title="Show" />
  </QueryClientProvider>)

  fireEvent.click(screen.getByRole('button', { name: 'Like Show' }))
  fireEvent.click(screen.getByRole('button', { name: 'Comments on Show' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Comment on Show' }), { target: { value: 'Great one' } })
  fireEvent.click(screen.getByRole('button', { name: 'Post' }))
  await waitFor(() => expect(request.mock.calls.length).toBeGreaterThan(2))
  fireEvent.click(screen.getByRole('button', { name: 'Share Show' }))

  await screen.findByText('Link copied')
  const paths = request.mock.calls.map((call) => call[1])
  expect(paths).toEqual(expect.arrayContaining([
    '/activity/p1/like?liked=true', '/activity/p1/comments', '/activity/p1/share',
  ]))
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('view=activity&post=p1'))
})
