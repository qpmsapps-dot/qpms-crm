/** Parse a signed KM entry. A missing sign means addition. */
export function parseSignedKmInput(input) {
  const text = String(input ?? '').trim();
  if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(text)) {
    throw new TypeError('Enter KM with up to two decimal places');
  }
  const km = Number(text);
  if (!Number.isFinite(km) || km === 0) {
    throw new TypeError('KM adjustment must be nonzero');
  }
  return km;
}
