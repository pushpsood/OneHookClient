import { useState } from 'react';
import { Lock, MessageCircle, Sparkles } from 'lucide-react';
import { MrOneHookPlan } from 'onehook-mr-onehook-client';
import { ChatIntroStoriesDialog } from '../components/chat/ChatOverlays';
import { useAppStore } from '../store/app-store';
import { openMrOneHookPro, useMrOneHookPro } from '../store/mr-onehook-pro-store';
import { SubscriptionTier } from '../types';
import { trackProps, UiElement } from '../lib/analytics/analytics';

export function HookedTitle({ waiting = false }: { waiting?: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center gap-5 [@media(max-height:640px)]:flex-row [@media(max-height:640px)]:gap-3">
      <div className="flex size-16 items-center justify-center rounded-full border-2 border-accent [@media(max-height:640px)]:size-11">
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

interface HookedActionsProps {
  userId: string;
  onOpenChat: () => void;
  onOpenMrOneHook: () => void;
}

export function HookedActions({ userId, onOpenChat, onOpenMrOneHook }: HookedActionsProps) {
  const tier = useAppStore(state => state.userState?.subscriptionTier);
  const pro = useMrOneHookPro(userId);
  const showUpgrade = tier != null && tier !== SubscriptionTier.INFINITY &&
    pro.proVisible && pro.plan === MrOneHookPlan.FREE;
  const [tour, setTour] = useState<'chat' | 'mrOneHook' | null>(null);
  const tourStyle = 'flex w-full min-h-11 items-center justify-center gap-2 rounded-lg border border-border text-sm font-medium hover:bg-accent/5 cursor-pointer';
  return (
    <div className="flex flex-col gap-3 [@media(max-height:380px)]:gap-1.5">
      <DiscoveryChatButton onClick={onOpenChat} />
      {showUpgrade && (
        <button
          type="button"
          onClick={openMrOneHookPro}
          {...trackProps(UiElement.DISCOVER_UPGRADE_OPEN)}
          className="w-full py-3 bg-[#e0559a] dark:bg-[#ff8fc7] text-[#1a0a12] text-sm font-semibold rounded-lg hover:brightness-95 transition cursor-pointer"
        >
          Get Mr OneHook Pro
        </button>
      )}
      <button
        type="button"
        onClick={() => setTour('mrOneHook')}
        data-track-exempt="disabled: pending telemetry web parity enablement for profile.mr_onehook_tour_open"
        className={tourStyle}
      >
        <Sparkles className="size-4" aria-hidden="true" /> How Mr.OneHook works
      </button>
      <button
        type="button"
        onClick={() => setTour('chat')}
        data-track-exempt="disabled: pending telemetry web parity enablement for profile.chat_tour_open"
        className={tourStyle}
      >
        <MessageCircle className="size-4" aria-hidden="true" /> How OneHook chat works
      </button>
      {tour && (
        <ChatIntroStoriesDialog
          open
          topic={tour}
          onClose={() => setTour(null)}
          onOpenChat={tour === 'mrOneHook' ? onOpenMrOneHook : onOpenChat}
        />
      )}
    </div>
  );
}

export function HookedState({ likes, ...actions }: HookedActionsProps & { likes: boolean }) {
  return (
    <section aria-labelledby="discovery-paused-title" className="flex h-full overflow-y-auto px-6 py-4 text-center [@media(max-height:380px)]:py-1">
      <div className="m-auto grid w-full max-w-xs items-center gap-6 [@media(max-height:540px)_and_(min-width:480px)]:max-w-2xl [@media(max-height:540px)_and_(min-width:480px)]:grid-cols-2">
        <div className="space-y-3" role="status">
          <HookedTitle />
          <p className="text-sm text-text-secondary leading-relaxed">
            {likes ? 'Likes are hidden' : 'Discovery is paused'} while you’re hooked. You can’t send or receive likes or roses.
            {!likes && <span className="[@media(max-height:540px)]:hidden"> Let your hook go or archive it to meet someone new.</span>}
          </p>
        </div>
        <HookedActions {...actions} />
      </div>
    </section>
  );
}
