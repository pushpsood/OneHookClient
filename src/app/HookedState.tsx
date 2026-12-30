import { Lock } from 'lucide-react';
import { trackProps, UiElement } from '../lib/analytics/analytics';

export function HookedTitle({ waiting = false }: { waiting?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-5 [@media(max-height:380px)]:gap-1">
      <div className="flex size-16 items-center justify-center rounded-full border-2 border-accent [@media(max-height:380px)]:size-12">
        <Lock className="size-6 text-accent" aria-hidden="true" />
      </div>
      <h2 id="discovery-paused-title" className="text-xl font-semibold text-text">
        {waiting ? 'Waiting to Unarchive' : 'You are hooked'}
      </h2>
    </div>
  );
}

export function DiscoveryChatButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      {...trackProps(UiElement.NAV_HOOKED_GO_TO_CHAT)}
      className="w-full py-3 bg-accent text-bg text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity cursor-pointer"
    >
      Go to Chat
    </button>
  );
}

export function HookedState({ likes, onOpenChat, onOpenRequests }: {
  likes: boolean;
  onOpenChat: () => void;
  onOpenRequests: () => void;
}) {
  return (
    <section aria-labelledby="discovery-paused-title" className="flex h-full overflow-y-auto px-6 py-4 text-center [@media(max-height:380px)]:py-1">
      <div className="m-auto grid w-full max-w-xs items-center gap-6 [@media(max-height:540px)_and_(min-width:480px)]:max-w-2xl [@media(max-height:540px)_and_(min-width:480px)]:grid-cols-2">
        <div className="space-y-3" role="status">
          <HookedTitle />
          <p className="text-sm text-text-secondary leading-relaxed">
            {likes ? 'Likes are hidden' : 'Discovery is paused'} while you’re hooked. You can’t send or receive likes or roses.
          </p>
        </div>
        <div className="space-y-3">
          <DiscoveryChatButton onClick={onOpenChat} />
          <button type="button" onClick={onOpenRequests} data-track-exempt="disabled: private requests"
            className="w-full min-h-11 rounded-lg border border-border text-sm font-medium hover:bg-accent/5 cursor-pointer">
            Hook requests
          </button>
        </div>
      </div>
    </section>
  );
}
