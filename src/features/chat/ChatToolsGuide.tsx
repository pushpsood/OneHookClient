import {
  Clock,
  CornerUpLeft,
  Inbox,
  Mic,
  MoreHorizontal,
  Paperclip,
  Phone,
  Plus,
  Search,
  Settings,
  Shield,
  Sparkles,
  Video,
  X,
  Info,
} from 'lucide-react';
import { ModalDialog } from '../../components/common/ModalDialog';

const tools = [
  {
    icons: [Clock],
    name: 'Disappearing messages',
    hint: 'Choose a timer for new messages you send in this chat.',
  },
  {
    icons: [Sparkles],
    name: 'Ask Mr OneHook',
    hint: 'Select messages and review what to share before you ask.',
  },
  {
    icons: [Search, Info],
    name: 'Find something',
    hint: 'Search the chat or open contact info for shared media.',
  },
  {
    icons: [Phone, Video],
    name: 'Talk live',
    hint: 'Start a voice or video call. Tap a lock to see when calls unlock.',
  },
  {
    icons: [CornerUpLeft, MoreHorizontal],
    name: 'Reply and react',
    hint: 'Use the menu beside a message to reply, react or star it.',
  },
  {
    icons: [Paperclip, Mic],
    name: 'Share more',
    hint: 'Attach a photo, file, contact or location. Use the mic for a voice note.',
  },
  { icons: [Inbox, Plus], name: 'Connect', hint: 'Review requests or add someone by username.' },
  {
    icons: [Shield, Settings],
    name: 'Safety and settings',
    hint: 'Use the shield to report or block. Use the gear for privacy, text size and wallpaper.',
  },
];

export function ChatToolsGuide({ onClose, onTour }: { onClose: () => void; onTour: () => void }) {
  return (
    <ModalDialog open onClose={onClose} labelledBy="chat-tools-heading" className="max-w-md">
      <div className="flex items-center justify-between border-b border-border pl-5 pr-2 py-1.5">
        <h2 id="chat-tools-heading" className="text-lg font-semibold tracking-tight">
          Chat tools
        </h2>
        <button
          type="button"
          aria-label="Close chat tools"
          onClick={onClose}
          data-track-exempt="disabled: local chat tools guide"
          className="flex size-11 items-center justify-center rounded-xl hover:bg-surface-hover"
        >
          <X className="size-5" />
        </button>
      </div>
      <dl className="space-y-4 overflow-y-auto p-5">
        {tools.map(({ icons, name, hint }) => (
          <div key={name} className="grid grid-cols-[3rem_1fr] gap-x-3">
            <dt className="contents">
              <span aria-hidden="true" className="row-span-2 flex justify-center gap-2 pt-0.5">
                {icons.map((Icon, index) => (
                  <Icon key={index} className="size-4 stroke-[1.75]" />
                ))}
              </span>
              <span className="text-sm font-semibold">{name}</span>
            </dt>
            <dd className="mt-0.5 text-[0.8125rem] leading-relaxed text-text-secondary">{hint}</dd>
          </div>
        ))}
      </dl>
      <button
        type="button"
        onClick={onTour}
        data-track-exempt="disabled: pending telemetry web parity enablement for chat.intro_tour_open"
        className="min-h-12 border-t border-border text-sm font-semibold hover:bg-surface-hover"
      >
        Take the chat tour
      </button>
    </ModalDialog>
  );
}
