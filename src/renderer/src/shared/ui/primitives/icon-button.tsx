import * as React from 'react'
import { executeCommand, useCommand, useCommandKeys } from '@/shared/lib/commands'
import { ariaKeyShortcuts } from '@/shared/lib/shortcuts'
import { Button, type ButtonProps } from '@/shared/ui/primitives/button'
import { Shortcut } from '@/shared/ui/primitives/kbd'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shared/ui/primitives/tooltip'

type IconButtonProps = Omit<ButtonProps, 'size' | 'aria-label' | 'title' | 'asChild'> & {
  label: string
  shortcut?: string
  /** Optional command ID from the unified registry: synchronizes shortcut hints, disabled state, and click handler. */
  commandId?: string
  size?: 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg'
  tooltipSide?: React.ComponentProps<typeof TooltipContent>['side']
}

function IconButton({
  label,
  shortcut,
  commandId,
  size = 'icon',
  variant = 'ghost',
  tooltipSide,
  disabled,
  onClick,
  ...props
}: IconButtonProps): React.ReactElement {
  const cmd = useCommand(commandId)
  const resolvedShortcut = useCommandKeys(commandId, shortcut)
  const resolvedDisabled = disabled ?? (cmd ? !cmd.enabled : undefined)
  const handleClick =
    onClick ?? (commandId ? () => void executeCommand(commandId, 'button') : undefined)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label={label}
          aria-keyshortcuts={ariaKeyShortcuts(resolvedShortcut)}
          size={size}
          variant={variant}
          disabled={resolvedDisabled}
          onClick={handleClick}
          {...props}
        />
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>
        {label}
        {resolvedShortcut && <Shortcut keys={resolvedShortcut} />}
      </TooltipContent>
    </Tooltip>
  )
}

export { IconButton, type IconButtonProps }
