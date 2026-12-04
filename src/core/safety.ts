// SECURITY-REVIEW: pre-send checks. Every warning must be acknowledged before Sign is enabled.
import type { ChainId } from './types';

export interface SafetyResult {
  errors: string[]; // block the send
  warnings: string[]; // must be acknowledged
}

/** Guess which chain family an address string belongs to (for wrong-chain errors). */
export type Family = 'evm' | 'btc' | 'dash' | 'tron' | 'ton' | 'kaspa' | 'unknown';

export function guessFamily(address: string): Family {
  const a = address.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return 'evm';
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return 'tron';
  if (/^[Xy7][1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return 'dash';
  if (/^(bc1|tb1|[13mn2])[a-zA-HJ-NP-Z0-9]{20,90}$/.test(a)) return 'btc';
  if (/^kaspa(test)?:/.test(a.toLowerCase())) return 'kaspa';
  if (/^[EUk0][Qf][A-Za-z0-9_-]{46}$/.test(a)) return 'ton';
  return 'unknown';
}

const familyOf: Record<ChainId, Exclude<Family, 'unknown'>> = {
  eth: 'evm',
  bsc: 'evm',
  polygon: 'evm',
  arbitrum: 'evm',
  btc: 'btc',
  dash: 'dash',
  tron: 'tron',
  ton: 'ton',
  kaspa: 'kaspa',
};

const familyName: Record<Exclude<Family, 'unknown'>, string> = {
  evm: '0x (Ethereum-style)',
  btc: 'Bitcoin',
  dash: 'Dash',
  tron: 'Tron',
  ton: 'TON',
  kaspa: 'Kaspa',
};

function core(addr: string): string {
  const a = addr.trim();
  if (a.toLowerCase().startsWith('kaspa')) return a.split(':')[1] ?? a;
  if (a.startsWith('0x')) return a.slice(2).toLowerCase();
  return a;
}

/** True when two different addresses share the first 4 and last 4 characters (address poisoning). */
export function looksLikePoisoning(candidate: string, known: string): boolean {
  const a = core(candidate);
  const b = core(known);
  if (a === b || a.length < 12 || b.length < 12) return false;
  const bodyA = a.replace(/^(bc1q|tb1q|bc1p|tb1p|q)/, '');
  const bodyB = b.replace(/^(bc1q|tb1q|bc1p|tb1p|q)/, '');
  return bodyA.slice(0, 4) === bodyB.slice(0, 4) && a.slice(-4) === b.slice(-4);
}

export function checkSend(params: {
  chain: ChainId;
  to: string;
  validAddress: boolean;
  ownAddresses: string[];
  knownAddresses: string[];
  amount: bigint;
  balance: bigint | null;
}): SafetyResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const to = params.to.trim();
  const fam = guessFamily(to);
  if (!to) errors.push('Enter a receiving address.');
  else if (!params.validAddress) {
    if (fam !== 'unknown' && fam !== familyOf[params.chain]) {
      errors.push(`This looks like a ${familyName[fam]} address. It cannot receive on this network.`);
    } else {
      errors.push('Address is not valid for this network (format or checksum failed).');
    }
  }
  if (params.amount <= 0n) errors.push('Enter an amount greater than zero.');
  if (params.balance !== null && params.amount > params.balance) errors.push('Amount is more than your balance.');
  if (params.validAddress) {
    const norm = (s: string) => core(s);
    if (params.ownAddresses.map(norm).includes(norm(to))) warnings.push('You are sending to your own address.');
    const known = params.knownAddresses.map(norm);
    if (!known.includes(norm(to))) warnings.push('First time sending to this address. Double-check every character.');
    const poison = params.knownAddresses.find((k) => looksLikePoisoning(to, k));
    if (poison) {
      warnings.push(
        `DANGER: this address looks like one you used before (${poison.slice(0, 8)}...${poison.slice(-6)}) but is different. This is a common scam (address poisoning).`,
      );
    }
    if (familyOf[params.chain] === 'evm') {
      warnings.push('0x addresses work on every EVM network. Confirm the receiver expects this exact network.');
    }
  }
  return { errors, warnings };
}
