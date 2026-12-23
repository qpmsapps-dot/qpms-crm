// Alternate codes identify the same physical store. Never create a second row
// or assign another AOP merely because a source workbook uses an alternate code.
export const retailStoreCodeKey = value => String(value ?? '').trim().toUpperCase();
export function alternateRetailStoreCodes(store) {
  const aliases=store?.alternate_store_codes ?? store?.metadata?.alternate_store_codes;
  if(!Array.isArray(aliases)) return [];
  return [...new Set(aliases.filter(v=>typeof v==='string').map(retailStoreCodeKey).filter(v=>v&&v!==retailStoreCodeKey(store?.store_code)))];
}
export function retailStoreCodeIndex(stores) {
  const index = new Map();
  for (const store of stores || []) {
    const codes = [retailStoreCodeKey(store.store_code), ...alternateRetailStoreCodes(store)].filter(Boolean);
    for (const code of codes) index.set(code, index.has(code) ? null : store);
  }
  return index;
}
