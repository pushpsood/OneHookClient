// Revision numbers can exceed JavaScript's safe integer range. The draft identity
// never transfers to a different request, even when both drafts have the same number.
function version(value?: string) {
  const parts = /^([^@]+)@([1-9]\d{0,18})$/.exec(value ?? '');
  if (!parts || parts[1] === 'legacy') return undefined;
  const revision = BigInt(parts[2]);
  return revision <= 9223372036854775807n ? { id: parts[1], revision } : undefined;
}

export function isMatchingCreate(token?: string) {
  return token === 'new' || token?.startsWith('new:') === true;
}

export function containsEdit(base?: string, accepted?: string, observed?: string) {
  const to = version(accepted), current = version(observed);
  if (!to || !current || to.id !== current.id || to.revision > current.revision) return false;
  if (isMatchingCreate(base)) return true;
  const from = version(base);
  return !!from && from.id === to.id && from.revision < to.revision;
}

type Command = { editToken?: string; operationId?: string };
type Receipt = Command & { baseEditToken?: string };

export function requireSaveReceipt(command: Command, reply: Receipt) {
  // Older readers and no-op responses do not carry an operation receipt. A partial
  // receipt, on the other hand, is never permission to update the local editor.
  if (reply.operationId === undefined && reply.baseEditToken === undefined) return;
  if (reply.operationId !== command.operationId || reply.baseEditToken !== command.editToken
      || !containsEdit(command.editToken, reply.editToken, reply.editToken)) {
    throw new Error('Profile changed. Reload before saving again.');
  }
}
