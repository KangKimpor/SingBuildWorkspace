import { useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Check, ChevronDown } from '@/components/icons'

export interface NoOptionItem {
  no: string
  description: string
}

/**
 * Suggests the next item number from a parent section number and existing item numbers in that section.
 * Handles dot-separated numbers ("1.1, 1.2, 1.3" -> "1.4", "2.9, 2.10" -> "2.11"), zero-padded codes ("A-01, A-02" -> "A-03"),
 * and trailing letter suffixes ("1.1a, 1.1b" -> "1.1c"), falling back to empty string when no sequence is clear.
 */
export function suggestNextItemNo(parentNo: string, existingNos: readonly string[]): string {
  const cleanParent = parentNo.trim()
  const nos = existingNos.map((s) => s.trim()).filter(Boolean)
  if (nos.length === 0) {
    if (!cleanParent) return ''
    return cleanParent.endsWith('.') ? `${cleanParent}1` : `${cleanParent}.1`
  }

  const numericGroups = new Map<string, { max: number; padWidth: number; count: number; lastIdx: number }>()
  nos.forEach((raw, idx) => {
    const m = /^(.*?)(\d+)$/.exec(raw)
    if (!m) return
    const stem = m[1]!
    const digits = m[2]!
    const num = Number(digits)
    const pad = digits.length >= 2 && digits.startsWith('0') ? digits.length : 0
    const prev = numericGroups.get(stem)
    if (prev) {
      prev.max = Math.max(prev.max, num)
      prev.padWidth = Math.max(prev.padWidth, pad)
      prev.count += 1
      prev.lastIdx = idx
    } else {
      numericGroups.set(stem, { max: num, padWidth: pad, count: 1, lastIdx: idx })
    }
  })

  if (numericGroups.size > 0) {
    const parentPrefix = cleanParent ? (cleanParent.endsWith('.') ? cleanParent : `${cleanParent}.`) : ''
    let bestStem = ''
    let best = parentPrefix ? numericGroups.get(parentPrefix) : undefined
    if (best) {
      bestStem = parentPrefix
    } else {
      for (const [stem, info] of numericGroups) {
        if (!best || info.count > best.count || (info.count === best.count && info.lastIdx > best.lastIdx)) {
          best = info
          bestStem = stem
        }
      }
    }
    if (best) {
      const next = best.max + 1
      const numStr = best.padWidth > 0 ? String(next).padStart(best.padWidth, '0') : String(next)
      return `${bestStem}${numStr}`
    }
  }

  const letterGroups = new Map<string, { maxCode: number; count: number; lastIdx: number }>()
  nos.forEach((raw, idx) => {
    const m = /^(.*?)([A-Za-z])$/.exec(raw)
    if (!m) return
    const stem = m[1]!
    if (stem !== '' && !/[\d.\-_/\s]$/.test(stem)) return
    const ch = m[2]!
    const upper = ch === ch.toUpperCase()
    const key = `${stem}\u0000${upper ? 'U' : 'L'}`
    const code = ch.charCodeAt(0)
    const prev = letterGroups.get(key)
    if (prev) {
      prev.maxCode = Math.max(prev.maxCode, code)
      prev.count += 1
      prev.lastIdx = idx
    } else {
      letterGroups.set(key, { maxCode: code, count: 1, lastIdx: idx })
    }
  })

  if (letterGroups.size > 0) {
    let bestKey = ''
    let best: { maxCode: number; count: number; lastIdx: number } | undefined
    for (const [key, info] of letterGroups) {
      if (!best || info.count > best.count || (info.count === best.count && info.lastIdx > best.lastIdx)) {
        best = info
        bestKey = key
      }
    }
    if (best) {
      const [stem = ''] = bestKey.split('\u0000')
      const lastChar = String.fromCharCode(best.maxCode)
      if (lastChar !== 'z' && lastChar !== 'Z') {
        return `${stem}${String.fromCharCode(best.maxCode + 1)}`
      }
      if (stem && /\d$/.test(stem)) {
        return suggestNextItemNo(cleanParent, [stem])
      }
    }
  }

  if (cleanParent) return cleanParent.endsWith('.') ? `${cleanParent}1` : `${cleanParent}.1`
  return ''
}

type ComboboxChoice =
  | { key: string; kind: 'new'; no: string }
  | { key: string; kind: 'existing'; no: string; description: string; count: number }

export interface NoComboboxProps {
  id: string
  value: string
  placeholder: string
  suggestedNext: string
  existingItems: readonly NoOptionItem[]
  maxLength: number
  disabled?: boolean
  portalContainer?: HTMLElement | null
  onChange: (next: string) => void
  onPickSuggested?: (next: string) => void
}

export function NoCombobox({
  id,
  value,
  placeholder,
  suggestedNext,
  existingItems,
  maxLength,
  disabled,
  portalContainer,
  onChange,
  onPickSuggested,
}: NoComboboxProps) {
  const [open, setOpen] = useState(false)
  const [filterQuery, setFilterQuery] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(-1)
  const anchorRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()

  const dedupedExisting = useMemo(() => {
    const byNo = new Map<string, { no: string; description: string; count: number }>()
    for (const item of existingItems) {
      const cleanNo = item.no.trim()
      if (!cleanNo) continue
      const key = cleanNo.toLowerCase()
      const existing = byNo.get(key)
      if (existing) {
        existing.count += 1
      } else {
        byNo.set(key, { no: cleanNo, description: item.description.trim(), count: 1 })
      }
    }
    return [...byNo.values()]
  }, [existingItems])

  const allChoices = useMemo<ComboboxChoice[]>(() => {
    const list: ComboboxChoice[] = []
    if (suggestedNext) {
      list.push({ key: `new:${suggestedNext}`, kind: 'new', no: suggestedNext })
    }
    for (const item of dedupedExisting) {
      list.push({ key: `ex:${item.no}`, kind: 'existing', no: item.no, description: item.description, count: item.count })
    }
    return list
  }, [suggestedNext, dedupedExisting])

  const visibleChoices = useMemo(() => {
    const q = filterQuery?.trim().toLowerCase() ?? ''
    if (!q) return allChoices
    return allChoices.filter((opt) => {
      if (opt.kind === 'new') return opt.no.toLowerCase().includes(q) || `new: ${opt.no}`.toLowerCase().includes(q)
      return opt.no.toLowerCase().includes(q) || opt.description.toLowerCase().includes(q)
    })
  }, [allChoices, filterQuery])

  const hasChoices = allChoices.length > 0
  const showMenu = open && visibleChoices.length > 0
  const safeActive = activeIndex >= 0 && activeIndex < visibleChoices.length ? activeIndex : -1
  const activeOptionId = showMenu && safeActive >= 0 ? `${listId}-opt-${safeActive}` : undefined
  const trimmedValue = value.trim().toLowerCase()

  const pickChoice = (choice: ComboboxChoice) => {
    if (choice.kind === 'new' && onPickSuggested) {
      onPickSuggested(choice.no)
    } else {
      onChange(choice.no)
    }
    setOpen(false)
    setFilterQuery(null)
    setActiveIndex(-1)
    if (inputRef.current?.isConnected) inputRef.current.focus()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      if (!hasChoices) return
      e.preventDefault()
      if (!showMenu) {
        setFilterQuery(null)
        setOpen(true)
        setActiveIndex(0)
      } else {
        setActiveIndex((prev) => (prev + 1) % visibleChoices.length)
      }
    } else if (e.key === 'ArrowUp') {
      if (!hasChoices) return
      e.preventDefault()
      if (!showMenu) {
        setFilterQuery(null)
        setOpen(true)
        setActiveIndex(visibleChoices.length - 1)
      } else {
        setActiveIndex((prev) => (prev - 1 + visibleChoices.length) % visibleChoices.length)
      }
    } else if (e.key === 'Enter' && showMenu && safeActive >= 0) {
      e.preventDefault()
      const picked = visibleChoices[safeActive]
      if (picked) pickChoice(picked)
    } else if (e.key === 'Escape' && showMenu) {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      setActiveIndex(-1)
    } else if (e.key === 'Tab' && open) {
      setOpen(false)
      setActiveIndex(-1)
    }
  }

  return (
    <Popover.Root
      open={showMenu}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setFilterQuery(null)
          setActiveIndex(-1)
        }
      }}
    >
      <div className="mat-combobox">
        <Popover.Anchor asChild>
          <div ref={anchorRef} className="mat-combobox-field">
            <input
              ref={inputRef}
              id={id}
              type="text"
              role="combobox"
              className="mat-source-mono"
              aria-autocomplete="list"
              aria-expanded={showMenu}
              aria-controls={showMenu ? listId : undefined}
              aria-activedescendant={activeOptionId}
              placeholder={placeholder}
              value={value}
              maxLength={maxLength}
              disabled={disabled}
              autoComplete="off"
              onClick={() => {
                if (!disabled && hasChoices && !open) {
                  setFilterQuery(null)
                  setOpen(true)
                  setActiveIndex(-1)
                }
              }}
              onChange={(e) => {
                const next = e.target.value
                onChange(next)
                setFilterQuery(next)
                setActiveIndex(-1)
                if (hasChoices) setOpen(true)
              }}
              onKeyDown={handleKeyDown}
            />
            {hasChoices && (
              <button
                type="button"
                className="mat-combobox-toggle"
                tabIndex={-1}
                disabled={disabled}
                aria-label={showMenu ? 'Hide item numbers' : 'Show item numbers'}
                aria-expanded={showMenu}
                aria-controls={showMenu ? listId : undefined}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (disabled) return
                  setFilterQuery(null)
                  setActiveIndex(-1)
                  setOpen((prev) => !prev)
                  inputRef.current?.focus()
                }}
              >
                <ChevronDown size={13} aria-hidden="true"/>
              </button>
            )}
          </div>
        </Popover.Anchor>
        {showMenu && (
          <Popover.Portal container={portalContainer ?? undefined}>
            <Popover.Content
              className="glass glass-select-menu mat-combobox-menu"
              data-material="thick"
              align="start"
              sideOffset={6}
              collisionPadding={8}
              onOpenAutoFocus={(e) => e.preventDefault()}
              onCloseAutoFocus={(e) => e.preventDefault()}
              onPointerDownOutside={(e) => {
                if (anchorRef.current?.contains(e.target as Node)) e.preventDefault()
              }}
              onFocusOutside={(e) => {
                if (anchorRef.current?.contains(e.target as Node)) e.preventDefault()
              }}
            >
              <div id={listId} role="listbox" aria-label="No. suggestions">
                {visibleChoices.map((choice, idx) => {
                  const selected = choice.kind === 'existing' && trimmedValue === choice.no.toLowerCase()
                  const active = idx === safeActive
                  return (
                    <button
                      key={choice.key}
                      id={`${listId}-opt-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-active={active || undefined}
                      className="glass-select-option mat-combobox-opt"
                      tabIndex={-1}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => pickChoice(choice)}
                    >
                      {choice.kind === 'new' ? (
                        <span className="mat-combobox-opt-main">
                          <span className="mat-no-new-tag">New:</span>
                          <span className="mat-source-mono mat-no-code">{choice.no}</span>
                        </span>
                      ) : (
                        <span className="mat-combobox-opt-main">
                          <span className="mat-source-mono mat-no-code">{choice.no}</span>
                          <span className="mat-no-desc">
                            {choice.description || 'Untitled'}
                            {choice.count > 1 ? ` (${choice.count} rows)` : ''}
                          </span>
                        </span>
                      )}
                      {selected && <Check size={14} aria-hidden="true"/>}
                    </button>
                  )
                })}
              </div>
            </Popover.Content>
          </Popover.Portal>
        )}
      </div>
    </Popover.Root>
  )
}
