import { hasDiscoveryAccess } from '../../lib/app-mode';
import type { MrOneHookMessage } from '../../lib/mr-onehook-contract';
import { useAppStore } from '../../store/app-store';

// Only the account tier grants web access. Pro can be purchased separately,
// and the browse callback additionally depends on matching being on.
export function useWebDiscoveryAccess() {
  return useAppStore(state => hasDiscoveryAccess(state.userState));
}

const discoverySteps = new Set(['interest', 'refine', 'discover', 'browse']);
export function isDiscoveryStep(kind?: string) {
  return !!kind && discoverySteps.has(kind);
}

const commands = new Set([
  'find a match', 'refine my matches', 'discover by interest', 'review discover',
  'preview my saved interests for discover', 'preview saved interests',
  'show profiles', 'show me profiles', 'save for discover', 'confirm discover',
]);

// Also catch direct commands typed or pasted into the personal composer.
// Product questions and conversations that mention a match still go through.
export function isDiscoveryPrompt(text: string, last?: MrOneHookMessage): boolean {
  const command = text.trim().replace(/\s+/g, ' ').replace(/[.!?]+$/, '').toLowerCase();
  if (!command) return false;
  if (commands.has(command) || /^(?:confirm|cancel) [a-f\d]{10}$/.test(command)) return true;
  if (/^(?:check|review|improve|help me improve) my (?:matches|discover|matching|match preferences|matching settings)$/.test(command)) return true;
  const request = command.replace(/^(?:onehook[, ]+)?(?:please |can you |could you )?/, '');
  if (/^(?:find|suggest|look for|show|match me with) (?:me )?(?:someone|people|a match|matches|a partner|profiles)(?:$| (?:who|that|with|interested in|into|near|in|for)\b)/.test(request)) return true;
  const step = last?.role === 'assistant' && !last.isError ? last.nextStep : undefined;
  if (!step || !isDiscoveryStep(step.kind) || !(Date.parse(step.expiresAt) > Date.now())) return false;
  return !!step.replies?.some(reply => reply.toLowerCase() === command) ||
    /^(?:save(?: it)?|just browse|browse)$/.test(command);
}
