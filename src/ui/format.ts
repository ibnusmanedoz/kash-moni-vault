import { formatUnits, parseUnits } from 'viem';

export function fmt(amount: bigint, decimals: number, maxFrac = 8): string {
  const s = formatUnits(amount, decimals);
  const [i, f = ''] = s.split('.');
  const frac = f.slice(0, maxFrac).replace(/0+$/, '');
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac ? `${int}.${frac}` : int;
}

/** Exact decimal string -> smallest unit. Throws a friendly error on bad input. */
export function parseAmount(input: string, decimals: number): bigint {
  const s = input.trim().replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error('Enter a number like 0.25');
  const frac = s.split('.')[1] ?? '';
  if (frac.length > decimals) throw new Error(`Too many decimal places (max ${decimals})`);
  return parseUnits(s, decimals);
}

export function short(addr: string, n = 6): string {
  return addr.length > n * 2 + 3 ? `${addr.slice(0, n + 2)}...${addr.slice(-n)}` : addr;
}
