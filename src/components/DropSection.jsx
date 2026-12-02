import { useDroppable } from '@dnd-kit/core'

// A plain <section> that's also a drop target, highlighted while something
// is dragged over it. Which drags it actually accepts is decided by the
// collision detection in App.jsx.
export default function DropSection({ id, className, children }) {
  const { setNodeRef, isOver } = useDroppable({ id })
  return (
    <section ref={setNodeRef} className={`${className}${isOver ? ' is-drag-over' : ''}`}>
      {children}
    </section>
  )
}
