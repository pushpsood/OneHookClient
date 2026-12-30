import { Trash2 } from 'lucide-react';
import { trackProps, type UiElementId, type UiTrackOptions } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

interface Props {
  label: string;
  title?: string;
  disabled: boolean;
  element: UiElementId;
  context?: UiTrackOptions['context'];
  onRemove: () => void;
}

/** Always follows the review badge, even when a field has no saved verdict yet. */
export function ProfileRemoveButton({ label, title, disabled, element, context, onRemove }: Props) {
  return (
    <button
      type="button"
      title={title ?? label}
      aria-label={label}
      disabled={disabled}
      onClick={onRemove}
      {...trackProps(element, { context })}
      className="ml-auto grid size-11 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-surface-hover hover:text-red-600 disabled:opacity-50"
    >
      <Trash2 className={ICON_SECTION.section.rowIcon} aria-hidden />
    </button>
  );
}
