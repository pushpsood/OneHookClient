import { Clock } from 'lucide-react';
import { HeaderSelect } from '../../components/common/HeaderSelect';
import {
  DISAPPEARING_PRESETS,
  formatDisappearingLong,
  formatDisappearingShort,
} from '../../lib/chat-timeline';
import { ICON_SECTION } from '../../lib/icon-tokens';

export function DisappearingTimer({
  seconds,
  onChange,
}: {
  seconds: number;
  onChange: (seconds: number) => void;
}) {
  const preset = DISAPPEARING_PRESETS.find((option) => option.seconds === seconds);
  return (
    <HeaderSelect
      label="Disappearing messages timer"
      value={String(seconds)}
      onChange={(value) => onChange(Number(value))}
      className={`px-1.5 @max-[20rem]:px-0 text-xs font-medium tabular-nums ${seconds ? 'text-[#305dcc] dark:text-blue-300' : 'text-text-secondary'}`}
      display={
        <>
          <Clock className={ICON_SECTION.toolbar.subHeaderIcon} />
          <span className="hidden @min-[27rem]:inline">Disappearing</span>
          <span>
            {seconds === 86400 ? '24h' : seconds ? formatDisappearingShort(seconds) : 'Off'}
          </span>
        </>
      }
    >
      <optgroup label="Disappearing messages">
        {!preset && <option value={seconds}>{formatDisappearingLong(seconds)}</option>}
        {DISAPPEARING_PRESETS.map(({ seconds, label }) => (
          <option key={seconds} value={seconds}>
            {label}
          </option>
        ))}
      </optgroup>
    </HeaderSelect>
  );
}
