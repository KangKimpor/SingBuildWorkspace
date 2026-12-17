import './GlassSelect.css'
import * as Popover from '@radix-ui/react-popover'
import { Check, ChevronDown } from '@/components/icons'
import { Children, isValidElement, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { statusColor, tint } from '@/components/WorkspaceUI'
import type { Priority, TaskStatus } from '@/data'
import type { ReactNode, RefObject, SelectHTMLAttributes } from 'react'

type Choice = { value: string; label: ReactNode; disabled?: boolean; group?: string }

const PRIORITY_COLOR: Record<Priority, 'green' | 'yellow' | 'red'> = {
  Low: 'green',
  Medium: 'yellow',
  High: 'red',
  Urgent: 'red',
}

function choices(children: ReactNode, group?: string): Choice[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<{ value?: string; children?: ReactNode; disabled?: boolean; label?: string }>(child)) return []
    if (child.type === 'optgroup') return choices(child.props.children, child.props.label)
    return [{ value: String(child.props.value ?? child.props.children), label: child.props.children, disabled: child.props.disabled, group }]
  })
}

function renderPill(value: string, label: ReactNode) {
  const color = statusColor[value as TaskStatus] ?? PRIORITY_COLOR[value as Priority]
  return color ? <span className="status-badge" style={tint(color)}>{label}</span> : label
}

function renderChoiceContent(
  value: string,
  label: ReactNode,
  adornment?: (value: string) => ReactNode,
  suffix?: (value: string) => ReactNode,
  renderOption?: (value: string, label: ReactNode) => ReactNode,
) {
  const body = renderOption ? renderOption(value, label) : renderPill(value, label)
  return adornment || suffix
    ? <span className="glass-select-value">{adornment?.(value)}{body}{suffix?.(value)}</span>
    : body
}

function GlassSelectMenu({
  id,
  listRef,
  label,
  options,
  current,
  adornment,
  suffix,
  renderOption,
  onChoose,
}: {
  id: string
  listRef: RefObject<HTMLDivElement | null>
  label?: string
  options: Choice[]
  current: string
  adornment?: (value: string) => ReactNode
  suffix?: (value: string) => ReactNode
  renderOption?: (value: string, label: ReactNode) => ReactNode
  onChoose: (value: string) => void
}) {
  const searchRef = useRef({ query: '', at: 0 })
  return (
    <div
      ref={listRef}
      id={id}
      role="listbox"
      tabIndex={-1}
      aria-label={label}
      onKeyDown={(e) => {
        const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)')]
        if (items.length === 0) return
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (index + 1) % items.length : e.key === 'ArrowUp' ? (index - 1 + items.length) % items.length : -1
        if (next >= 0) { e.preventDefault(); items[next]?.focus() }
        else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
          const now = Date.now()
          const prev = searchRef.current
          const ch = e.key.toLowerCase()
          const sameChar = now - prev.at < 500 && prev.query.length === 1 && prev.query === ch
          const query = sameChar ? ch : (now - prev.at < 500 ? prev.query + ch : ch)
          searchRef.current = { query, at: now }
          const start = sameChar && index >= 0 ? index + 1 : 0
          const ordered = [...items.slice(start), ...items.slice(0, start)]
          const match = ordered.find((item) => item.textContent?.trim().toLowerCase().startsWith(query))
            ?? (query.length > 1 ? items.find((item) => item.textContent?.trim().toLowerCase().startsWith(ch)) : undefined)
          if (match) { e.preventDefault(); match.focus() }
        }
      }}
    >
      {options.map((option, index) => (
        <div key={`${option.group || ''}:${option.value}`} role="presentation">
          {option.group && option.group !== options[index - 1]?.group && <p className="glass-select-group">{option.group}</p>}
          <button
            type="button"
            className="glass-select-option"
            role="option"
            aria-selected={current === option.value}
            disabled={option.disabled}
            tabIndex={-1}
            onClick={() => onChoose(option.value)}
          >
            <span>{renderChoiceContent(option.value, option.label, adornment, suffix, renderOption)}</span>
            {current === option.value && <Check size={14} aria-hidden="true" />}
          </button>
        </div>
      ))}
    </div>
  )
}

type Props = SelectHTMLAttributes<HTMLSelectElement> & {
  /** A mark drawn before a choice, in the menu and on the closed control. A native <option> can only hold text. */
  adornment?: (value: string) => ReactNode
  /** A mark drawn after a choice's text, in the same two places. */
  suffix?: (value: string) => ReactNode
  /** Custom visual renderer for a choice inside both the closed control and the popup options. */
  renderOption?: (value: string, label: ReactNode) => ReactNode
  /** Optional portal target (e.g. a container inside a modal Dialog so focus and scroll stay inside the dialog). */
  portalContainer?: HTMLElement | null
}

/** Native select remains the form value; the floating menu provides the visual control. */
export function GlassSelect({ children, value, defaultValue, onChange, className = '', adornment, suffix, renderOption, portalContainer, ...props }: Props) {
  const [open, setOpen] = useState(false)
  const [everOpened, setEverOpened] = useState(false)
  const [uncontrolled, setUncontrolled] = useState(defaultValue)
  const select = useRef<HTMLSelectElement>(null)
  const control = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const { 'aria-label': ariaLabel, 'aria-labelledby': ariaLabelledBy, ...selectProps } = props
  const [label, setLabel] = useState(ariaLabel)
  useLayoutEffect(() => {
    if (ariaLabel) return
    const parent = select.current?.closest('label') ?? control.current?.labels?.[0]
    if (parent) {
      const text = [...parent.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join(' ').trim()
      if (text) setLabel(text)
    }
  }, [ariaLabel])
  const options = useMemo(() => choices(children), [children])
  const current = String(value ?? uncontrolled ?? options[0]?.value ?? '')
  const selected = useMemo(() => options.find((option) => option.value === current), [options, current])
  const handleOpenChange = (next: boolean) => {
    if (next && !everOpened) setEverOpened(true)
    setOpen(next)
  }
  const choose = (next: string) => {
    if (!select.current) return
    const wasInMenu = list.current?.contains(document.activeElement)
    select.current.value = next
    select.current.dispatchEvent(new Event('change', { bubbles: true }))
    setUncontrolled(next)
    setOpen(false)
    if (wasInMenu && control.current?.isConnected) control.current.focus()
  }
  const accessibleLabel = ariaLabel ?? label
  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <select {...selectProps} id={undefined} ref={select} hidden aria-hidden="true" tabIndex={-1} value={value} defaultValue={defaultValue} onChange={onChange}>{children}</select>
      <Popover.Trigger asChild>
        <button type="button" ref={control} id={props.id} className={`glass-select ${className}`} role="combobox" aria-label={accessibleLabel} aria-labelledby={ariaLabelledBy} aria-expanded={open} aria-controls={id} aria-haspopup="listbox" disabled={props.disabled} onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); handleOpenChange(true) }
        }}><span>{renderChoiceContent(current, selected?.label, adornment, suffix, renderOption)}</span><ChevronDown size={13} aria-hidden="true" /></button>
      </Popover.Trigger>
      {everOpened && (
        <Popover.Portal container={portalContainer ?? undefined}>
          <Popover.Content className="glass glass-select-menu" data-material="thick" align="start" sideOffset={8} collisionPadding={12} onOpenAutoFocus={(e) => {
            e.preventDefault()
            list.current?.querySelector<HTMLElement>('[aria-selected="true"]:not(:disabled),[role="option"]:not(:disabled)')?.focus()
          }}>
            <GlassSelectMenu
              id={id}
              listRef={list}
              label={accessibleLabel}
              options={options}
              current={current}
              adornment={adornment}
              suffix={suffix}
              renderOption={renderOption}
              onChoose={choose}
            />
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  )
}
