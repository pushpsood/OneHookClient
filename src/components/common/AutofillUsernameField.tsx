/**
 * The account's username for password managers, in a form whose own fields don't show it (the code or
 * password step, setting or resetting a password). Safari / iCloud Keychain and Chrome pair a password
 * with the username field before it in the same form, so this decides which saved login is offered and
 * which one a new password is saved to.
 *
 * Visually hidden with `sr-only` but kept in the DOM as a real text input: password managers skip
 * `type="hidden"` and `display: none` fields. Not interactive: read-only, out of the tab order and
 * hidden from assistive technology, so it has no telemetry id.
 */
export function AutofillUsernameField({ id, value }: { id: string; value: string }) {
  if (!value) return null;
  return (
    <input
      id={id}
      type="text"
      name="username"
      autoComplete="username"
      value={value}
      readOnly
      tabIndex={-1}
      aria-hidden="true"
      className="sr-only"
    />
  );
}
