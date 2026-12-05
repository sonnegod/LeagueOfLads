export async function request(path, options = {}) {
  const response = await fetch(`/api/draft-lab${path}`, { ...options, cache: 'no-store', credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...options.headers } });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Draft Lab request failed'), { status: response.status });
  return data;
}

export const stamp = iso => iso ? new Date(iso).toLocaleString() : 'Unknown';
export const shortDate = value => {
  const date = new Date(value?.length === 10 ? `${value}T12:00:00` : value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};
export const pct = (count, total) => total ? `${Math.round(100 * count / total)}%` : '—';

export const selectStyles = {
  control: base => ({ ...base, minHeight: 36, background: '#0b1424', borderColor: '#334155', boxShadow: 'none', minWidth: 0 }),
  menu: base => ({ ...base, background: '#111d30', border: '1px solid #334155', overflow: 'hidden', zIndex: 40 }),
  menuPortal: base => ({ ...base, zIndex: 10030 }),
  option: (base, state) => ({ ...base, padding: '7px 10px', background: state.isSelected ? '#1e3a5f' : state.isFocused ? '#182b43' : '#111d30', color: '#e2e8f0', fontSize: '.8rem' }),
  singleValue: base => ({ ...base, color: '#e2e8f0', maxWidth: '100%' }),
  input: base => ({ ...base, color: '#e2e8f0' }),
  placeholder: base => ({ ...base, color: '#94a3b8', fontSize: '.8rem' }),
  valueContainer: base => ({ ...base, padding: '2px 7px' }),
  dropdownIndicator: base => ({ ...base, padding: 5, color: '#94a3b8' }),
};
// "8/12 (67%)": a count out of a total, with its share.
export const frac = (count, total) => total ? `${count}/${total} (${pct(count, total)})` : '—';
export const record = (wins, games) => games ? `${wins}–${games - wins}` : '—';
