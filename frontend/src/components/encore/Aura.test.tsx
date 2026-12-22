import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { Points } from './Aura'

it('shows a total as the spark and a number, without naming it', () => {
  const { container } = render(<Points total={1640} />)
  expect(screen.getByText('1,640 points')).toBeInTheDocument()
  expect(container).not.toHaveTextContent(/aura/i)
})
