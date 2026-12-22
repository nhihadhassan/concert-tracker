import { useEffect, type ReactNode } from 'react'
import { m, useMotionValue, useSpring } from 'motion/react'
import { useCinematicMotion } from '../../hooks/useCinematicMotion'

export function Tilt({
  children,
  className,
}: {
  children: ReactNode
  className: string
}) {
  const { disabled } = useCinematicMotion()
  const x = useMotionValue(0),
    y = useMotionValue(0)
  const rotateX = useSpring(x, { stiffness: 180, damping: 24 })
  const rotateY = useSpring(y, { stiffness: 180, damping: 24 })
  useEffect(() => {
    if (disabled) {
      x.set(0)
      y.set(0)
      rotateX.jump(0)
      rotateY.jump(0)
    }
  }, [disabled, x, y, rotateX, rotateY])
  return (
    <m.div
      className={className}
      style={{ rotateX, rotateY }}
      onPointerMove={(event) => {
        if (disabled || event.pointerType === 'touch') return
        const rect = event.currentTarget.getBoundingClientRect()
        x.set((0.5 - (event.clientY - rect.top) / rect.height) * 9)
        y.set(((event.clientX - rect.left) / rect.width - 0.5) * 13)
      }}
      onPointerLeave={() => {
        x.set(0)
        y.set(0)
      }}
      onPointerCancel={() => {
        x.set(0)
        y.set(0)
      }}
    >
      {children}
    </m.div>
  )
}
