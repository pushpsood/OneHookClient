import { useState } from 'react';
import { FlaskConical, Loader } from 'lucide-react';
import { useToast } from '../../components/common/Toast';
import { ModalDialog } from '../../components/common/ModalDialog';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { RESEARCH_CONSENT_COPY as COPY, formatGrantedAt, useResearchConsent } from './research-consent';

/**
 * Settings > Research: "Help improve OneHook". Optional and off by default. The server's consent text
 * is shown as a three-line preview that "Read more" expands in place to the full text, with a link to
 * the privacy policy. Turning it on records the version and hash of
 * the text shown here; turning it off asks first ("Your research data will be deleted"), then sends
 * `granted: false`.
 */
export function ResearchConsentCard() {
  const { showToast } = useToast();
  const { consent, loading, loadError, saving, save } = useResearchConsent();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [textExpanded, setTextExpanded] = useState(false);
  const granted = consent?.granted === true;

  const turnOn = async () => {
    setNotice(null);
    const out = await save(true);
    if (out.kind === 'saved') showToast(COPY.turnedOn, 'success');
    else if (out.kind === 'text_changed') setNotice(COPY.textChanged);
    else showToast(out.message, 'error');
  };

  const turnOff = async () => {
    setNotice(null);
    const out = await save(false);
    setConfirmOpen(false);
    if (out.kind === 'saved') showToast(COPY.turnedOff, 'success');
    else if (out.kind === 'failed') showToast(out.message, 'error');
  };

  const status = !consent
    ? ''
    : granted
      ? consent.grantedAt != null
        ? COPY.onSince(formatGrantedAt(consent.grantedAt))
        : COPY.on
      : COPY.off;

  return (
    <div className="bg-surface-card border border-border p-4 sm:p-6 rounded-2xl space-y-4" data-testid="research-consent-card">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <FlaskConical className={`${ICON_SECTION.section.rowIcon} text-text-secondary mt-0.5 shrink-0`} aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <h3 id="research-consent-title" className="text-base font-bold text-text">
              {COPY.toggle}
            </h3>
            {consent && (
              <p className="text-xs text-text-secondary" data-testid="research-consent-status">
                {status}
              </p>
            )}
          </div>
        </div>
        {consent && (
          <button
            type="button"
            role="switch"
            aria-checked={granted}
            aria-labelledby="research-consent-title"
            disabled={saving}
            onClick={() => (granted ? setConfirmOpen(true) : void turnOn())}
            {...trackProps(UiElement.SETTINGS_RESEARCH_CONSENT_TOGGLE, { action: 'toggle', value: granted ? 'off' : 'on' })}
            className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              granted ? 'bg-ig-blue' : 'bg-border'
            }`}
          >
            <span
              aria-hidden="true"
              className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                granted ? 'translate-x-5' : ''
              }`}
            />
          </button>
        )}
      </div>

      {loading && !consent && (
        <p className="text-xs text-text-secondary inline-flex items-center gap-2">
          <Loader className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Loading…
        </p>
      )}

      {loadError && !consent && (
        <p role="alert" className="text-xs text-red-500">
          {loadError}
        </p>
      )}

      {consent && (
        <>
          {notice && (
            <p role="status" className="text-xs font-medium text-amber-600">
              {notice}
            </p>
          )}
          {granted && consent.version !== null && consent.version !== consent.currentVersion && (
            <p className="text-xs text-text-secondary">{COPY.olderVersion}</p>
          )}
          {/* Layered notice: a short preview, expanded in place to the full text. */}
          <div className="rounded-xl border border-border bg-surface p-3 space-y-2">
            <p
              id="research-consent-text"
              className={`text-xs leading-relaxed text-text whitespace-pre-line ${textExpanded ? '' : 'line-clamp-3'}`}
              data-testid="research-consent-text"
              data-expanded={textExpanded}
            >
              {consent.text}
            </p>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                aria-expanded={textExpanded}
                aria-controls="research-consent-text"
                onClick={() => setTextExpanded((v) => !v)}
                {...trackProps(UiElement.SETTINGS_RESEARCH_CONSENT_TEXT_EXPAND, {
                  action: 'tap',
                  value: textExpanded ? 'collapse' : 'expand',
                })}
                className="text-xs font-semibold text-accent hover:underline"
              >
                {textExpanded ? COPY.readLess : COPY.readMore}
              </button>
              <a
                href={consent.privacyPolicyUrl}
                target="_blank"
                rel="noopener noreferrer"
                {...trackProps(UiElement.SETTINGS_RESEARCH_PRIVACY_LINK)}
                className="text-xs font-semibold text-accent underline"
              >
                {COPY.privacyLink}
              </a>
            </div>
          </div>
        </>
      )}

      <ModalDialog
        open={confirmOpen}
        onClose={() => !saving && setConfirmOpen(false)}
        labelledBy="research-consent-off-title"
        className="max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-surface-card border border-border p-5 sm:p-6 space-y-4 shadow-2xl"
      >
        <h3 id="research-consent-off-title" className="text-sm font-semibold text-text">
          {COPY.confirmTitle}
        </h3>
        <p className="text-xs text-text-secondary leading-relaxed">{COPY.confirmMessage}</p>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setConfirmOpen(false)}
            disabled={saving}
            {...trackProps(UiElement.SETTINGS_RESEARCH_CONSENT_CONFIRM, { action: 'dismiss' })}
            className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover disabled:opacity-50"
          >
            {COPY.confirmCancel}
          </button>
          <button
            type="button"
            onClick={() => void turnOff()}
            disabled={saving}
            aria-busy={saving}
            {...trackProps(UiElement.SETTINGS_RESEARCH_CONSENT_CONFIRM, { action: 'submit' })}
            className="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-2"
          >
            {saving && <Loader className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {COPY.confirmSubmit}
          </button>
        </div>
      </ModalDialog>
    </div>
  );
}
