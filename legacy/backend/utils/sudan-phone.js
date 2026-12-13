/** Convert supported Sudanese local/international number formats to E.164. */
export function normalizeSudanPhone(input) {
  const latinDigits = String(input || "")
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
  let value = latinDigits.replace(/[\s().-]/g, "");
  if (value.startsWith("00")) value = `+${value.slice(2)}`;
  if (/^0[0-9]{9}$/.test(value)) value = `+249${value.slice(1)}`;
  else if (/^249[0-9]{9}$/.test(value)) value = `+${value}`;
  if (!/^\+249[1-9][0-9]{8}$/.test(value)) return null;
  return value;
}
