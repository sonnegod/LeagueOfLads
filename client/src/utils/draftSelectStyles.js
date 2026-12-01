const draftSelectStyles = {
  control: base => ({ ...base, background: '#0b1424', borderColor: '#334155', minWidth: 0 }),
  menu: base => ({ ...base, background: '#111827', zIndex: 10 }),
  singleValue: base => ({ ...base, color: '#e2e8f0' }),
  input: base => ({ ...base, color: '#e2e8f0' }),
  option: (base, state) => ({ ...base, background: state.isFocused ? '#1e3a5f' : '#111827', color: '#e2e8f0' }),
};
export default draftSelectStyles;
