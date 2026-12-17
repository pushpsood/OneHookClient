import { callSdk, sdkClient } from './sdk-client';

/**
 * The member appeal routes (Identity, public: no Cognito session; the appeal ticket from the refusal
 * stands in for one; lib/account-restricted.ts). Failures are the shared ApiError (`status`, `code`,
 * and the SDK exception as `details`, which carries `nextAppealAt` on 429 APPEAL_TOO_SOON):
 *
 *  - every route: 401 `APPEAL_TICKET_INVALID` (bad or older than 30 minutes: verify the number again);
 *  - status and submit: 409 `NOT_RESTRICTED` (no longer suspended or banned);
 *  - submit: 400 (10 to 1000 characters after trimming), 409 `APPEAL_OPEN`, 429 `APPEAL_TOO_SOON`;
 *  - delete-account: 409 `NO_ACCOUNT` (a ban-ledger number with no account).
 */
export const AppealsApi = {
  /** `POST /identity/appeals/status`. */
  status: (ticket: string) => callSdk(() => sdkClient.getAppealStatus({ ticket })),

  /** `POST /identity/appeals` (202). */
  submit: (ticket: string, message: string) => callSdk(() => sdkClient.submitAppeal({ ticket, message })),

  /** `POST /identity/appeals/delete-account` (202 `DELETION_SCHEDULED`). */
  deleteData: (ticket: string) => callSdk(() => sdkClient.requestDeletionWhileRestricted({ ticket })),
};
