import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { Camera, Trash2, MessageCircle, Pencil, BadgeCheck, ChevronDown } from 'lucide-react';
import type { UserProfile } from '../../types';
import { IdentityApi } from '../../api/identity';
import { passkeysFollowUsername } from '../../lib/remember-signed-in-account';
import { errorStatus, errorMessage } from '../../lib/api-errors';
import { normalizeUsername, usernameFormatError, updateUsernameFailure, checkFromResponse, checkFromError, usernameCheckMessage } from '../../lib/account-setup';
import { ProfileApi } from '../../api/profile';
import { avatarVerdict, pictureError, rejectedPicture, saveWithFaceCheck, withAvatar } from './profile-photos';
import { usePictureConfirmation } from './usePictureConfirmation';
import { useAppStore } from '../../store/app-store';
import { useToast } from '../../components/common/Toast';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { MediaImage } from '../../components/common/MediaImage';
import { ModerationBadge } from '../../components/ui/ModerationBadge';
import { DateOfBirthField, LockedDateOfBirth } from '../../components/onboarding/DateOfBirthField';
import { DOB_LOCKED_HINT, DOB_PROVISIONAL_HINT, ageOn, validateDob } from '../../utils/dob';
import { Screen, UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

/**
 * The chat profile (docs/chat-only-profiles.md R1): display name, date of birth (18+, immutable) and an
 * optional avatar. Every account has one, and it is all a hook partner — or the recipient of a request —
 * ever sees. Saved with `PUT /profile/chat`; the avatar is media of purpose CHAT, so turning matching
 * off never touches it. Birth time and place are not asked for here: they belong to the matching
 * profile (ProfileView's matching editor).
 */
export function ChatProfileCard({ user, onSaved, onChoosePhoto, busy, onBusy }: {
  user: UserProfile;
  onSaved?: () => unknown;
  onChoosePhoto?: () => void;
  busy?: boolean;
  onBusy?: (busy: boolean) => void;
}) {
  const { confirm, dialog } = usePictureConfirmation(user.id);
  const verdict = avatarVerdict(user);
  const { setCurrentUser } = useAppStore();
  const { showToast } = useToast();
  const fieldStatus = user.fieldModerationStatus || {};
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [displayName, setDisplayName] = useState(user.displayName || user.name || '');

  useEffect(() => {
    setDisplayName(user.displayName || user.name || '');
  }, [user.displayName, user.name]);

  // Date of birth is read-only. The one exception: a member whose date is a provisional estimate may
  // enter their real date ONCE (the server then locks it).
  const dobIsProvisional = Boolean(user.birthDetails?.provisional);
  const lockedDob = user.birthDetails?.date && !dobIsProvisional ? user.birthDetails.date : '';
  const [realDob, setRealDob] = useState('');
  const [realDobConfirmed, setRealDobConfirmed] = useState(false);
  const realDobReady = dobIsProvisional && realDob !== '' && realDobConfirmed && !validateDob(realDob);
  const displayAge = (realDobReady ? ageOn(realDob) : null) ?? user.age;
  // birthDetails is sent only to replace a provisional date, and then carries only the date.
  const birthDetailsToSend = realDobReady ? { date: realDob } : undefined;

  const uploadAvatar = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || busy || uploading) return;
    setUploading(true);
    onBusy?.(true);
    try {
      const key = await ProfileApi.uploadMedia(file, 'CHAT');
      const saved = await saveWithFaceCheck(keep => {
        if (useAppStore.getState().currentUser?.id !== user.id) throw new Error('Account changed');
        return ProfileApi.upsertChat({ editToken: user.chatEditToken, avatarKey: key, ...(keep && { keepUnverified: true }) });
      }, confirm);
      const latest = useAppStore.getState().currentUser;
      if (!saved || latest?.id !== user.id) return;
      setCurrentUser(withAvatar(latest, key));
      showToast(user.matchingStatus ? 'Profile picture saved for review.' : 'Profile picture saved.', 'success');
      void onSaved?.();
    } catch (err) {
      showToast(pictureError(err), 'error');
    } finally {
      setUploading(false);
      onBusy?.(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removeAvatar = async () => {
    if (busy || uploading || user.matchingStatus) return;
    setUploading(true);
    onBusy?.(true);
    try {
      // An explicit "" clears the avatar (an omitted field would keep it).
      await ProfileApi.upsertChat({ editToken: user.chatEditToken, clearAvatar: true });
      setCurrentUser({ ...user, avatarKey: undefined });
      showToast('Photo removed.', 'success');
    } catch {
      showToast('Could not remove photo.', 'error');
    } finally {
      setUploading(false);
      onBusy?.(false);
    }
  };

  const save = async () => {
    const name = displayName.trim();
    if (!name) {
      showToast('Please enter your name.', 'error');
      return;
    }
    setSaving(true);
    onBusy?.(true);
    try {
      await ProfileApi.upsertChat({
        editToken: user.chatEditToken,
        displayName: name,
        ...(birthDetailsToSend ? { birthDetails: birthDetailsToSend } : {}),
      });
      const nameChanged = name !== (user.displayName || '');
      setCurrentUser({
        ...user,
        name,
        displayName: name,
        age: displayAge,
        ...(birthDetailsToSend ? { birthDetails: birthDetailsToSend, birthDateOnFile: true } : {}),
        chatModerationStatus: nameChanged ? 'PENDING_TEXT' : user.chatModerationStatus,
        fieldModerationStatus: nameChanged ? { ...fieldStatus, displayName: 'PENDING' } : fieldStatus,
      });
      showToast('Profile updated.', 'success');
      void onSaved?.();
    } catch (err) {
      showToast(errorMessage(err, 'Profile save failed — please try again.'), 'error');
    } finally {
      setSaving(false);
      onBusy?.(false);
    }
  };

  const name = user.displayName || user.name;
  return (
    <section className="profile-identity rounded-3xl border border-border bg-surface-card" aria-labelledby="chat-profile-title">
      <input
        type="file"
        ref={fileInputRef}
        onChange={uploadAvatar}
        accept="image/*"
        className="hidden"
        aria-label="Choose a profile photo"
      />
      {dialog}
      <div className="profile-cover">
        <svg className="profile-orbit" aria-hidden="true" viewBox="0 0 360 180" fill="none">
          <g stroke="currentColor" strokeWidth="1">
            <ellipse cx="216" cy="100" rx="211" ry="63" transform="rotate(-27 216 100)" opacity=".5" />
            <ellipse cx="226" cy="90" rx="145" ry="80" transform="rotate(32 226 90)" opacity=".4" />
            <path d="M16 178C85 189 142 127 179 99S239 50 251 72C263 34 308 45 292 77C284 94 255 110 248 118C235 110 205 94 207 72C210 49 237 46 251 72" strokeWidth="1.6" />
          </g>
          <g fill="currentColor"><circle cx="101" cy="163" r="3"/><circle cx="287" cy="143" r="3"/>
            <path d="M165 48q0 11 10 11q-10 0-10 11q0-11-10-11q10 0 10-11M309 90q0 7 7 7q-7 0-7 7q0-7-7-7q7 0 7-7"/>
          </g>
        </svg>
        <button type="button" className="profile-avatar" disabled={busy || uploading || saving}
          aria-label={user.avatarKey ? 'Change photo' : 'Add photo'}
          title={user.avatarKey ? 'Change photo' : 'Add photo'}
          onClick={() => fileInputRef.current?.click()}
          {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD, { context: Screen.PROFILE_EDIT })}>
          {user.avatarKey
            ? <MediaImage src={user.avatarKey} alt="Your profile photo" className="size-full rounded-full object-cover" />
            : <span className="text-3xl font-semibold" aria-hidden>{name?.trim().slice(0, 1).toUpperCase() || <Camera />}</span>}
          <span className="profile-camera">{uploading ? <LoadingSpinner /> : <Camera className="size-4" aria-hidden />}</span>
        </button>
        <div className="min-w-0 relative [overflow-wrap:anywhere]">
          <h2 id="chat-profile-title" className="text-[11px] uppercase tracking-[0.15em] font-semibold text-indigo-100 flex items-center gap-2">
            <MessageCircle className={ICON_SECTION.section.headingIcon} aria-hidden="true" /> Your chat profile
          </h2>
          <div className="profile-name">
            {name || 'Add your name'}{user.age != null && <span className="font-normal">, {user.age}</span>}
            {user.verified && <BadgeCheck className="ml-2 inline-block size-5 fill-blue-500 align-baseline" aria-label="Verified" />}
          </div>
          <UsernameEditor key={user.id} userId={user.id} />
        </div>
      </div>
      <div className="profile-card-body">
        <p className="text-xs text-text-secondary leading-relaxed">
          Your name, age and photo are visible to people you’re hooked with and people whose requests you can still accept.
        </p>
        <div className="flex flex-wrap items-center gap-2 empty:hidden">
          {onChoosePhoto && (
            <button type="button" disabled={busy || uploading || saving} onClick={onChoosePhoto}
              {...trackProps(UiElement.PROFILE_EDIT_PHOTO_SET_PRIMARY)}
              className="py-2 px-3 border border-border rounded-lg text-xs font-semibold cursor-pointer">
              Choose approved photo
            </button>
          )}
          {user.avatarKey && !user.matchingStatus && (
            <button
              type="button"
              onClick={() => void removeAvatar()}
              disabled={busy || uploading || saving}
              {...trackProps(UiElement.PROFILE_EDIT_PHOTO_REMOVE, { context: Screen.PROFILE_EDIT })}
              className="py-1.5 px-3 border border-border text-xs font-semibold rounded-lg hover:bg-surface-hover transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className={ICON_SECTION.section.actionIcon} aria-hidden="true" /> Remove photo
            </button>
          )}
          <ModerationBadge status={verdict} showLabel className="text-[10px]" />
          {rejectedPicture(verdict) && (
            <p className="w-full text-xs text-text-secondary">
              Only you can see this picture. {onChoosePhoto ? 'Choose an approved photo below or upload a replacement.' : 'Upload another photo to replace it.'}
            </p>
          )}
        </div>
        <details className="group" open={!name || !user.matchingStatus || dobIsProvisional}>
          <summary className="flex flex-wrap min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold"
            {...trackProps(UiElement.PROFILE_EDIT_OPEN)}>
            <Pencil className="size-4" aria-hidden /> Edit chat details
            {(displayName !== (name || '') || (dobIsProvisional && realDob)) &&
              <span className="text-xs text-text-secondary group-open:hidden">Unsaved</span>}
            <ChevronDown className="ml-auto size-4 group-open:rotate-180" aria-hidden />
          </summary>
          <div className="space-y-4 pt-3">
            <Field label="Display Name *" htmlFor="chat-display-name" badge={<ModerationBadge status={fieldStatus.displayName} showLabel />}>
              <input
                id="chat-display-name"
                placeholder="Your first name"
                value={displayName}
                maxLength={100}
                onChange={(e) => setDisplayName(e.target.value)}
                className="field-input rounded-xl focus:placeholder-transparent"
              />
            </Field>

            {lockedDob ? (
              <Field label="Date of birth">
                <LockedDateOfBirth isoDate={lockedDob} hint={DOB_LOCKED_HINT} />
              </Field>
            ) : dobIsProvisional ? (
              <div className="space-y-2">
                <p className="text-sm font-bold">{DOB_PROVISIONAL_HINT}</p>
                <DateOfBirthField
                  value={realDob}
                  onChange={setRealDob}
                  confirmed={realDobConfirmed}
                  onConfirmedChange={setRealDobConfirmed}
                />
              </div>
            ) : null}

            <Field label="Age">
              <div className="field-input rounded-xl opacity-80" aria-readonly>
                {displayAge ?? '—'}
              </div>
            </Field>

            <button
              type="button"
              onClick={() => void save()}
              disabled={busy || uploading || saving}
              {...trackProps(UiElement.PROFILE_EDIT_SAVE, { context: Screen.PROFILE_EDIT })}
              className="w-full py-3 rounded-xl bg-accent text-bg text-sm font-semibold hover:opacity-90 transition-opacity disabled:opacity-40 cursor-pointer"
            >
              {saving ? 'Saving…' : 'Save chat profile'}
            </button>
          </div>
        </details>
      </div>
    </section>
  );
}

function Field({
  label,
  htmlFor,
  badge,
  children,
}: {
  label: string;
  htmlFor?: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="block space-y-2">
      <div className="flex items-center justify-between">
        <label htmlFor={htmlFor} className="text-xs font-semibold text-text-secondary">
          {label}
        </label>
        {badge}
      </div>
      {children}
    </div>
  );
}

function UsernameEditor({ userId }: { userId: string; key?: string }) {
  const [current, setCurrent] = useState('');
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checked, setChecked] = useState('');
  const [justSaved, setJustSaved] = useState(false);
  const next = normalizeUsername(input);
  const available = checked !== '' && checked === next;
  const formatError = usernameFormatError(next);

  useEffect(() => {
    let active = true;
    if (!current) {
      void IdentityApi.getUser(userId).then(user => {
        if (!active || !user.username) return;
        setCurrent(user.username);
        setInput(value => value || user.username || '');
      }).catch(() => { /* A member can still enter a new handle. */ });
    }
    return () => { active = false; };
  }, [current, userId]);

  const save = async () => {
    if (busy || formatError || normalizeUsername(current) === next) return;
    setBusy(true);
    setError('');
    if (!available) {
      try {
        const response = await IdentityApi.checkUsernameAvailability(next);
        const state = checkFromResponse(response);
        if (state.kind === 'available' && normalizeUsername(response.username) === next) setChecked(next);
        else setError(state.kind === 'current' ? 'That’s already your username.' :
          state.kind === 'available' ? 'Check this username again.' : usernameCheckMessage(state) || '');
      } catch (err) {
        setError(usernameCheckMessage(checkFromError(err)) || '');
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const result = await IdentityApi.updateUsername(next);
      const saved = normalizeUsername(result.username || next);
      void passkeysFollowUsername(saved);
      setCurrent(saved);
      setJustSaved(true);
      setEditing(false);
    } catch (err) {
      setChecked('');
      const failure = updateUsernameFailure(err);
      setError(errorStatus(err) === 429 ? 'You can change your username once every 24 hours.' :
        failure.kind === 'taken' ? 'That username is taken.' :
        failure.kind === 'unchanged' ? 'That’s already your username.' : failure.message);
    } finally {
      setBusy(false);
    }
  };

  if (!editing) return (
    <button type="button" className="inline-flex gap-2 items-center text-indigo-100 text-sm hover:text-white min-h-9 max-w-full"
      {...trackProps(UiElement.PROFILE_EDIT_OPEN)} aria-label="Edit username"
      onClick={() => { setError(''); setChecked(''); setInput(current); setEditing(true); }}>
      <span>{current ? '@' + current : 'Choose a username'}</span>
      {justSaved && <span role="status" className="text-emerald-200">Saved</span>}
      <Pencil className="size-4" aria-hidden />
    </button>
  );
  return (
    <div className="space-y-2 p-3 mt-2 bg-surface-card text-text rounded-xl">
      <label htmlFor="profile-username" className="text-sm font-medium">Username</label>
      <input id="profile-username" autoComplete="username" autoCapitalize="none" spellCheck={false}
        value={input} className="field-input rounded-xl" placeholder="your.username" disabled={busy}
        onChange={e => { setChecked(''); setInput(e.target.value); setError(''); }} />
      <p className="text-xs text-text-secondary" aria-live="polite">
        {error || (input && formatError) || (available ? 'Available' : '')}
      </p>
      <p className="text-xs text-text-secondary">
        Saves immediately. Your old username and QR code will stop working for hook requests.
        You can change your username once every 24 hours.
      </p>
      <div className="flex flex-wrap gap-4 text-sm">
        <button type="button" disabled={busy || Boolean(formatError) || normalizeUsername(current) === next} onClick={() => void save()}
          className={`font-semibold disabled:opacity-50 ${available ? 'text-emerald-700' : 'text-accent'}`}
          {...(available ? trackProps(UiElement.PROFILE_EDIT_SAVE, { action: 'submit' }) : trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT))}>
          {busy ? (available ? 'Saving…' : 'Checking…') : available ? 'Save username' : 'Check availability'}
        </button>
        <button type="button" disabled={busy} onClick={() => setEditing(false)}
          {...trackProps(UiElement.PROFILE_EDIT_OPEN, { action: 'dismiss' })}>Cancel</button>
      </div>
    </div>
  );
}
