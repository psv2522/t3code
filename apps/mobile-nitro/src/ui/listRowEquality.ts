/** True when every field of two rows' data is identical, so the native row can keep its bind. */
export function sameRowData<Data extends object>(
  left: { readonly data: Data },
  right: { readonly data: Data },
): boolean {
  for (const key in left.data) if (left.data[key] !== right.data[key]) return false;
  return true;
}
