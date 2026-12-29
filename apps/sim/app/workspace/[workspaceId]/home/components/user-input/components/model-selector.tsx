'use client'

import { useMemo, useState } from 'react'
import { cn, Combobox, type ComboboxOption, OptionDetail } from '@sim/emcn'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { resolveTypedOptionValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/combobox/typed-value'
import { getAgentModelOptions } from '@/blocks/utils'
import { useProviderModels } from '@/hooks/queries/providers'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { getProviderIcon } from '@/providers/models'
import { useProvidersStore } from '@/stores/providers'

interface ModelSelectorProps {
  workspaceId: string
  value?: string
  onChange: (model: string | undefined) => void
}

/** Editable Agent model field scoped to the local Chat gateway. */
export function ModelSelector({ workspaceId, value, onChange }: ModelSelectorProps) {
  const { localAgentModel } = useDeploymentShape()
  const { isModelUsable, isPermissionReady, isPermissionFetching } = usePermissionConfig()
  const { isLoading, isError } = useProviderModels('omniroute', workspaceId)
  const models = useProvidersStore((state) => state.providers.omniroute.models)

  const { choices, options } = useMemo(() => {
    const discovered = new Set(models)
    const choices =
      isPermissionReady && !isError
        ? getAgentModelOptions().filter(({ id }) => discovered.has(id) && isModelUsable(id))
        : []
    const options = choices.map((option): ComboboxOption => ({
      value: option.id,
      label: option.displayLabel ?? option.label,
      icon: option.icon,
      detail: option.detail,
      searchTerms: option.searchTerms,
    }))
    return { choices, options }
  }, [models, isModelUsable, isPermissionReady, isError])

  const [cleared, setCleared] = useState(false)
  const model = value ?? (cleared ? '' : (localAgentModel ?? ''))
  const selected = options.find((option) => option.value === model)
  const SelectedIcon =
    selected?.icon ?? (model.startsWith('omniroute/') ? getProviderIcon(model) : null)
  const label = selected?.label ?? model
  return (
    <div className='w-[clamp(120px,calc(100cqw-268px),280px)]'>
      <Combobox
        aria-label='Model'
        editable
        filterOptions
        options={options}
        value={label}
        selectedValue={model}
        placeholder='Type or select a model...'
        className={cn(
          'allow-scroll h-[30px] overflow-x-auto rounded-full border-transparent bg-transparent focus-visible:border-transparent focus-visible:bg-[var(--surface-hover)] hover-hover:bg-[var(--surface-hover)]',
          SelectedIcon ? 'pl-7' : 'text-[var(--text-icon)]'
        )}
        overlayContent={
          SelectedIcon && (
            <div className='flex w-full [scrollbar-width:none] items-center truncate text-[var(--text-icon)]'>
              <SelectedIcon className='mr-2 size-3 shrink-0' />
              <div className='truncate'>{label}</div>
              {selected?.detail && (
                <OptionDetail detail={selected.detail} className='ml-2' aria-hidden />
              )}
            </div>
          )
        }
        onChange={(text) => {
          setCleared(text === '')
          onChange(resolveTypedOptionValue(text, choices, model) || undefined)
        }}
        onOpenChange={(open) => {
          if (!open) setCleared(false)
        }}
        inputProps={{ autoComplete: 'off', maxLength: 512 }}
        isLoading={isLoading || (!isPermissionReady && isPermissionFetching)}
        error={
          isError
            ? 'Could not load models'
            : isPermissionReady
              ? null
              : 'Could not load model permissions'
        }
        dropdownWidth={280}
      />
    </div>
  )
}
