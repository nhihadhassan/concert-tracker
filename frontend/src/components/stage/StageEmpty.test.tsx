import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { StageConcerts } from './StageConcerts'

afterEach(cleanup)

const empty = {
  chronological: true, concerts: [], allConcerts: [], personalConcerts: [], memberId: 'member',
  queuedReviewIds: new Set<string>(), reviewIssues: [], search: '',
  onReview: vi.fn(), onConfirmAttendance: vi.fn(), onOpen: vi.fn(), onClearSearch: vi.fn(),
}

it('opens an empty library on a blank ticket, with no filters or replay', () => {
  const add = vi.fn()
  const start = vi.fn((event: { preventDefault: () => void }) => event.preventDefault())
  render(<StageConcerts {...empty} onAdd={add} notices={<p>Offline</p>} onStartElsewhere={start}>
    {() => <input aria-label="Search" />}
  </StageConcerts>)
  fireEvent.click(screen.getByRole('button', { name: 'Add your first concert' }))
  expect(add).toHaveBeenCalledOnce()
  expect(screen.getByText('Offline')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Search' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Replay/ })).not.toBeInTheDocument()
  const history = screen.getByRole('link', { name: /Import past shows/ })
  expect(history).toHaveAttribute('href', '/?view=diary&import=1')
  fireEvent.click(history)
  expect(start).toHaveBeenCalledOnce()
})

it('leaves out import and discovery for accounts without them', () => {
  render(<StageConcerts {...empty} onAdd={vi.fn()}>{() => null}</StageConcerts>)
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
})
