const eligibleRoles = new Set(['FO', 'OPERATIONSMANAGER', 'BRANCHHEAD']);

export function gurukulamEmployeeInviteError({
  business, state, roleKey, userType, enabled, requestedAccess,
}) {
  if (String(business ?? '').trim().toLowerCase() !== 'gurukulam') return null;
  if (!enabled || state !== 'AP' || userType !== 'internal' || !eligibleRoles.has(roleKey)) {
    return 'Gurukulam employee invites require State AP and an eligible operations role.';
  }
  if (requestedAccess) return 'A Gurukulam employee invite cannot grant ticketing or client module access.';
  return null;
}
