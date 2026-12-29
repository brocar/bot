'use client'

import type { ReactNode } from 'react'
import {
  Combobox,
  type ComboboxOption,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
} from '@sim/emcn'

interface WorkerPickerProps {
  title: string
  value?: string | null
  onChange: (value: string | null) => void
  options: ComboboxOption[]
  actions: ComboboxOption[]
  disabled?: boolean
  renderTrigger?: (label: string) => ReactNode
}

/** Agent fields use the editor combobox; Chat supplies its own compact menu trigger. */
export function WorkerPicker({
  title,
  value,
  onChange,
  options,
  actions,
  disabled,
  renderTrigger,
}: WorkerPickerProps) {
  const selected = value ?? ''
  const label = options.find((option) => option.value === selected)?.label ?? selected
  if (!renderTrigger) {
    // A directory can be named "retry"; action keys must be outside the directory alphabet.
    const actionRows = actions.map((action) => ({ ...action, value: `:${action.value}` }))
    return (
      <Combobox
        aria-label={`${title}: ${label}`}
        options={[...options, ...actionRows]}
        value={selected}
        disabled={disabled}
        onChange={(next) => onChange(next || null)}
      />
    )
  }
  return (
    <DropdownMenu>
      {renderTrigger(label)}
      <DropdownMenuContent side='top' align='start'>
        <DropdownMenuRadioGroup aria-label={title}>
          {options.map((option) => (
            <DropdownMenuItem
              key={option.value}
              role='menuitemradio'
              aria-checked={selected === option.value}
              disabled={option.disabled}
              onSelect={() => onChange(option.value || null)}
            >
              {option.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuRadioGroup>
        {actions.some((action) => action.keepOpen) && <DropdownMenuSeparator />}
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.value}
            disabled={action.disabled}
            onSelect={(event) => {
              if (action.keepOpen) event.preventDefault()
              action.onSelect?.()
            }}
          >
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
