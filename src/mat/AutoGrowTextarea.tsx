import { useLayoutEffect, useRef } from 'react'
import type { InputEvent, TextareaHTMLAttributes } from 'react'

const MIN_TEXTAREA_HEIGHT = 58
const MAX_TEXTAREA_HEIGHT = 180

function syncTextareaHeight(el: HTMLTextAreaElement | null) {
  if (!el) return
  if (typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content')) {
    el.style.height = ''
    return
  }
  el.style.height = 'auto'
  if (el.scrollHeight > 0) {
    const border = Math.max(0, el.offsetHeight - el.clientHeight)
    const next = Math.min(Math.max(el.scrollHeight + border, MIN_TEXTAREA_HEIGHT), MAX_TEXTAREA_HEIGHT)
    el.style.height = `${next}px`
  } else {
    el.style.height = ''
  }
}

/** Multi-line textarea that adapts its height to its content via `field-sizing: content` with a JS scrollHeight fallback. */
export function AutoGrowTextarea({ value, onInput, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    syncTextareaHeight(ref.current)
  }, [value])

  const handleInput = (e: InputEvent<HTMLTextAreaElement>) => {
    syncTextareaHeight(e.currentTarget)
    onInput?.(e)
  }

  return <textarea ref={ref} value={value} onInput={handleInput} {...props}/>
}
