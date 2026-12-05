/**
 * Markup that lets Apple Passwords / iCloud Keychain (Safari) and the Chrome / Edge password managers
 * offer, fill, generate and save OneHook passwords. Credentials saved for onehook.club are shared with
 * the iOS apps (webcredentials in apple-app-site-association), so a password saved here is offered
 * there and the other way round.
 */
import { PASSWORD_MIN_LENGTH } from './account-setup';

/**
 * The OneHook password rule (lib/account-setup.ts `passwordError`: 12+ characters with a letter, a
 * number and a symbol) in Apple's descriptor syntax. `required: lower, upper` means at least one
 * letter of either case.
 */
export const PASSWORD_RULES_DESCRIPTOR = `minlength: ${PASSWORD_MIN_LENGTH}; required: lower, upper; required: digit; required: special;`;

/**
 * A new-password input (set, reset or confirm): offers a generated password and saves it. Spread it
 * (`{...NEW_PASSWORD_AUTOFILL}`): `passwordrules` is Apple's attribute, not in React's typings, and
 * React passes the lowercase attribute through to the DOM unchanged. A JSX spread is not checked for
 * excess properties, so this keeps compiling if React's types are added to the project.
 */
export const NEW_PASSWORD_AUTOFILL = {
  type: 'password',
  autoComplete: 'new-password',
  passwordrules: PASSWORD_RULES_DESCRIPTOR,
} as const;
