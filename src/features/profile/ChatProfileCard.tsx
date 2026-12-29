import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { Camera, Trash2, MessageCircle, Pencil } from 'lucide-react';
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

  return (
    <section className="space-y-6" aria-labelledby="chat-profile-title">
      <input
        type="file"
        ref={fileInputRef}
        onChange={uploadAvatar}
        accept="image/*"
        className="hidden"
        aria-label="Choose a profile photo"
      />
      <div>
        <h2 id="chat-profile-title" className="text-[10px] uppercase tracking-[0.3em] font-black text-accent flex items-center gap-2">
          <MessageCircle className={ICON_SECTION.section.headingIcon} aria-hidden="true" /> Your chat profile
        </h2>
        <p className="mt-1 text-xs opacity-60 leading-relaxed">
          Your name, age and photo. Only the people you are hooked with see it, and people whose
          request you can still accept.
        </p>
      </div>

      {dialog}
      <div className="flex items-center gap-5">
        <span className="relative w-20 h-20 rounded-full overflow-hidden border-2 border-border bg-surface shrink-0">
          {user.avatarKey ? (
            <MediaImage src={user.avatarKey} alt="Your profile photo" className="w-full h-full object-cover" />
          ) : (
            <span className="w-full h-full flex items-center justify-center text-text-muted">
              <Camera className="w-7 h-7" aria-hidden="true" />
            </span>
          )}
          {uploading && (
            <span className="absolute inset-0 bg-black/75 flex items-center justify-center">
              <LoadingSpinner surface="dark" />
            </span>
          )}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy || uploading || saving}
            {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD, { context: Screen.PROFILE_EDIT })}
            className="py-1.5 px-4 bg-accent text-bg text-xs font-semibold rounded-lg hover:opacity-90 transition-opacity disabled:opacity-40 cursor-pointer"
          >
            {user.avatarKey ? 'Change photo' : 'Add photo'}
          </button>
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
              <Trash2 className={ICON_SECTION.section.actionIcon} aria-hidden="true" /> Remove
            </button>
          )}
          <ModerationBadge status={verdict} showLabel className="text-[10px]" />
          {rejectedPicture(verdict) && (
            <p className="w-full text-xs text-text-secondary">
              Only you can see this picture. {onChoosePhoto ? 'Choose an approved photo below or upload a replacement.' : 'Upload another photo to replace it.'}
            </p>
          )}
        </div>
      </div>

      <UsernameEditor key={user.id} userId={user.id} />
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
        <div className="field-input opacity-80" aria-readonly>
          {displayAge ?? '—'}
        </div>
      </Field>

      <button
        type="button"
        onClick={() => void save()}
        disabled={busy || uploading || saving}
        {...trackProps(UiElement.PROFILE_EDIT_SAVE, { context: Screen.PROFILE_EDIT })}
        className="w-full py-3 bg-accent text-bg text-xs font-black uppercase tracking-[0.3em] hover:opacity-90 transition-opacity disabled:opacity-40 cursor-pointer"
      >
        {saving ? 'Saving…' : 'Save chat profile'}
      </button>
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
        <label htmlFor={htmlFor} className="text-[9px] uppercase tracking-[0.25em] font-black opacity-40">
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
    <button type="button" className="inline-flex gap-2 items-center text-accent text-sm font-semibold"
      {...trackProps(UiElement.PROFILE_EDIT_OPEN)} aria-label="Edit username"
      onClick={() => { setError(''); setChecked(''); setInput(current); setEditing(true); }}>
      <span className="text-text-secondary">Username</span>
      <span>{current ? '@' + current : 'Choose a username'}</span>
      {justSaved && <span role="status" className="text-emerald-700">Saved</span>}
      <Pencil className="size-4" aria-hidden />
    </button>
  );
  return (
    <div className="space-y-2">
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
      <div className="flex gap-4 text-sm">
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
