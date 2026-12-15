// SECURITY-REVIEW: TON (Gram) adapter. SLIP-10 ed25519 key at m/44'/607'/0' (Trust Wallet layout).
import { Address, Cell, SendMode, TonClient, WalletContractV4, WalletContractV5R1, beginCell, external, internal, storeMessage, type MessageRelaxed } from '@ton/ton';
import { keyPairFromSeed } from '@ton/crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { deriveEd25519 } from '../core/keys';
import { wipe } from '../core/bytes';
import { net, PATHS } from '../core/networks';
import type { ChainAdapter, HistoryItem, NetworkMode, Prepared, SendDraft, SourceAddress, TonWalletVersion } from '../core/types';
import type { Transaction } from '@ton/core';
import { getJson } from './http';
import { base64ToHex, mergeHistory } from './history';

/** Upper bound we reserve for TON network fees when checking balance. */
export const TON_FEE_RESERVE = 15_000_000n; // 0.015 GRAM
/** GRAM attached to a jetton (USDT) transfer to pay its gas. Unused part is refunded. */
export const JETTON_GAS = 50_000_000n; // 0.05 GRAM
const JETTON_TRANSFER_OP = 0x0f8a7ea5;

/**
 * toncenter allows about 1 request per second without an API key and answers 429 beyond that.
 * Every TON request goes through this queue: one at a time, spaced out, retried on 429 only.
 */
export function createTonQueue(spacingMs = 1300, retries = 4, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  let tail: Promise<unknown> = Promise.resolve();
  let last = 0;
  const is429 = (e: any) => e?.response?.status === 429 || e?.status === 429 || /\b429\b/.test(String(e?.message ?? ''));
  return function call<T>(fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      for (let attempt = 0; ; attempt++) {
        const wait = last + spacingMs - Date.now();
        if (wait > 0) await sleep(wait);
        last = Date.now();
        try {
          return await fn();
        } catch (e) {
          if (!is429(e) || attempt >= retries) {
            if (is429(e)) throw new Error('The TON network service is busy (too many requests). Wait a minute and try again.');
            throw e;
          }
          await sleep(1500 * (attempt + 1));
        }
      }
    };
    const p = tail.then(run, run);
    tail = p.catch(() => undefined);
    return p;
  };
}

/** Signed external message (with deploy code if the wallet was never used) as a BoC. */
export function buildExternalBoc(
  wallet: ReturnType<typeof tonWallet>,
  secretKey: Buffer,
  seqno: number,
  deployed: boolean,
  message: MessageRelaxed,
  sendAll = false,
): Buffer {
  const body = (wallet as any).createTransfer({
    seqno,
    secretKey,
    // sendAll: mode 128 moves the whole remaining balance (fees come out of it). Never +32 (would destroy the wallet).
    sendMode: sendAll ? SendMode.CARRY_ALL_REMAINING_BALANCE | SendMode.IGNORE_ERRORS : SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS,
    messages: [message],
  }) as Cell;
  const ext = external({ to: wallet.address, init: deployed ? undefined : wallet.init, body });
  return beginCell().store(storeMessage(ext)).endCell().toBoc();
}

/** TEP-74 jetton transfer body. forward 1 nanoton so the receiver (e.g. an exchange) sees the memo. */
export function jettonTransferBody(p: { amount: bigint; to: Address; responseTo: Address; memo?: string; queryId: bigint }): Cell {
  const b = beginCell()
    .storeUint(JETTON_TRANSFER_OP, 32)
    .storeUint(p.queryId, 64)
    .storeCoins(p.amount)
    .storeAddress(p.to)
    .storeAddress(p.responseTo)
    .storeBit(0) // no custom payload
    .storeCoins(1n);
  if (p.memo) b.storeBit(1).storeRef(beginCell().storeUint(0, 32).storeStringTail(p.memo).endCell());
  else b.storeBit(0);
  return b.endCell();
}

/** Reads a jetton transfer body back (for the confirm screen). */
export function readJettonTransferBody(body: Cell): { amount: bigint; to: Address; responseTo: Address; memo?: string } {
  const s = body.beginParse();
  if (s.loadUint(32) !== JETTON_TRANSFER_OP) throw new Error('Not a jetton transfer');
  s.loadUintBig(64);
  const amount = s.loadCoins();
  const to = s.loadAddress();
  const responseTo = s.loadAddress();
  if (s.loadBit()) throw new Error('Unexpected custom payload');
  s.loadCoins();
  let memo: string | undefined;
  if (s.loadBit()) {
    const c = s.loadRef().beginParse();
    if (c.loadUint(32) === 0) memo = c.loadStringTail();
  }
  return { amount, to, responseTo, memo };
}



/** Wallet v5 packs its subwallet number into 15 bits of the wallet id, so 0..32767 is the whole range. */
export const MAX_SUBWALLET = 32767;

/**
 * SECURITY-REVIEW: `subwallet` chooses both the address and the wallet id this key signs its
 * transfers with, so a wrong number signs for a different wallet. v5 only (v4 refuses anything
 * but 0), 15 bits wide, and wallet.ts keeps the rotation inside this range.
 * The TON wallet contract for a public key. `subwallet` says which address of that key we mean:
 * wallet v5 keeps one address per subwallet number (same key, same phrase), wallet v4 has exactly one.
 */
export function tonWallet(publicKey: Uint8Array, version: TonWalletVersion, mode: NetworkMode, subwallet = 0) {
  if (!Number.isInteger(subwallet) || subwallet < 0 || subwallet > MAX_SUBWALLET) throw new Error('Bad TON subwallet number');
  const pk = Buffer.from(publicKey);
  if (version === 'v4') {
    if (subwallet !== 0) throw new Error('TON wallet v4 has a single address');
    return WalletContractV4.create({ workchain: 0, publicKey: pk });
  }
  return WalletContractV5R1.create({
    publicKey: pk,
    walletId: {
      networkGlobalId: net(mode, 'ton').globalId,
      context: { walletVersion: 'v5r1', workchain: 0, subwalletNumber: subwallet },
    },
  });
}

export function tonAddressFromPublicKey(publicKey: Uint8Array, version: TonWalletVersion, mode: NetworkMode, subwallet = 0): string {
  return tonWallet(publicKey, version, mode, subwallet).address.toString({
    bounceable: false,
    urlSafe: true,
    testOnly: mode === 'testnet',
  });
}

/** Largest TON account number we derive a key for. */
export const MAX_TON_KEY_INDEX = 65535;

/**
 * SECURITY-REVIEW: SLIP-10 path of TON account `index`. Account 0 is the standard TON path, the
 * wallet every other app shows for this phrase. Every later account gets its own ed25519 key, so
 * its address shares nothing on-chain with the others: the public key written in each wallet
 * contract's data is different, which is what makes them impossible to group.
 */
export function tonKeyPath(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index > MAX_TON_KEY_INDEX) throw new Error('Bad TON account number');
  return index === 0 ? PATHS.ton : `m/44'/607'/${index}'`;
}

/** Public key of TON account `keyIndex`; the private key is wiped before returning. */
function tonPublicKey(seed: Uint8Array, keyIndex: number): Uint8Array {
  const priv = deriveEd25519(seed, tonKeyPath(keyIndex));
  try {
    return ed25519.getPublicKey(priv);
  } finally {
    wipe(priv);
  }
}

const queues = new Map<string, ReturnType<typeof createTonQueue>>();
function queueFor(endpoint: string) {
  let q = queues.get(endpoint);
  if (!q) queues.set(endpoint, (q = createTonQueue()));
  return q;
}

type Unsigned =
  | { kind: 'gram'; to: string; bounce: boolean; value: bigint; memo?: string; from: string; keyIndex: number; subwallet: number; all: boolean }
  | { kind: 'jetton'; jettonWallet: string; body: string; from: string; keyIndex: number; subwallet: number };

/** Exact smallest-unit -> text for the notes below (never floats). */
function fmtUnits(value: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = (value % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Which of our addresses pays. A TON transfer is signed by one wallet contract, so it must be a single
 * address: the first that covers amount + fee, else the biggest (so the error can name it).
 */
/**
 * Which key and subwallet a TON source address signs with. A current receive address (index i) is
 * account i at subwallet 0; an old rotated address carries keyIndex 0 and its subwallet number.
 */
export function tonSigningKey(src: SourceAddress): { keyIndex: number; subwallet: number } {
  return { keyIndex: src.keyIndex ?? src.index, subwallet: src.subwallet ?? 0 };
}

export function pickGramSource(held: { src: SourceAddress; bal: bigint }[], amount: bigint, max: boolean, reserve: bigint) {
  const biggest = held.reduce((a, b) => (b.bal > a.bal ? b : a));
  if (max) return biggest;
  return held.find((h) => h.bal >= amount + reserve) ?? biggest;
}

/** Which address's jetton wallet sends: the biggest holding at least `amount` (biggest of all for "send all"). */
export function pickJettonSource<T extends { src: SourceAddress; bal: bigint }>(held: T[], amount: bigint, max: boolean): T | undefined {
  if (!held.length) return undefined;
  const biggest = held.reduce((a, b) => (b.bal > a.bal ? b : a));
  if (max) return biggest;
  return held.filter((h) => h.bal >= amount).sort((a, b) => (b.bal > a.bal ? 1 : -1))[0];
}

export function tonAdapter(mode: NetworkMode, version: TonWalletVersion): ChainAdapter {
  const cfg = net(mode, 'ton');
  const client = new TonClient({ endpoint: cfg.toncenter, timeout: 15000 });
  const call = queueFor(cfg.toncenter);
  const fmtOpts = { bounceable: false, urlSafe: true, testOnly: mode === 'testnet' };
  const v3 = cfg.toncenter.replace('/api/v2/jsonRPC', '/api/v3');

  /** How toncenter v3 names an address in its answers (workchain:HEX). */
  const rawKey = (a: string) => Address.parse(a).toRawString().toUpperCase();

  /**
   * GRAM of many addresses in one v3 request. toncenter lists only accounts that exist, so a
   * missing one holds nothing. undefined when v3 does not answer properly - the caller then
   * falls back to the older one-request-per-address call, slower but always right.
   */
  async function gramBalances(addresses: string[]): Promise<bigint[] | undefined> {
    try {
      const q = addresses.map((a) => `address=${encodeURIComponent(a)}`).join('&');
      const r = await call(() =>
        getJson<{ accounts?: { address: string; balance: string }[] }>(`${v3}/accountStates?${q}&include_boc=false`),
      );
      if (!Array.isArray(r?.accounts)) return undefined;
      const by = new Map(r.accounts.map((a) => [String(a.address).toUpperCase(), BigInt(a.balance)]));
      return addresses.map((a) => by.get(rawKey(a)) ?? 0n);
    } catch {
      return undefined;
    }
  }

  /**
   * Jetton balances of many owners in one v3 request (toncenter's jetton index). undefined when
   * it fails or does not answer, so the caller can ask the contracts instead.
   */
  async function jettonBalances(master: string, owners: string[]): Promise<bigint[] | undefined> {
    try {
      const q = owners.map((a) => `owner_address=${encodeURIComponent(a)}`).join('&');
      const r = await call(() =>
        getJson<{ jetton_wallets?: { owner: string; balance: string }[] }>(
          `${v3}/jetton/wallets?jetton_address=${encodeURIComponent(master)}&${q}&limit=${Math.min(100, owners.length)}`,
        ),
      );
      if (!Array.isArray(r?.jetton_wallets)) return undefined;
      const by = new Map<string, bigint>();
      for (const w of r.jetton_wallets) {
        const k = String(w.owner).toUpperCase();
        by.set(k, (by.get(k) ?? 0n) + BigInt(w.balance));
      }
      return owners.map((a) => by.get(rawKey(a)) ?? 0n);
    } catch {
      return undefined;
    }
  }

  /** Our jetton wallet for a jetton master. Asked from the master contract (TEP-74 get_wallet_address). */
  async function jettonWalletOf(master: string, owner: string): Promise<Address> {
    const r = await call(() => client.runMethod(Address.parse(master), 'get_wallet_address', [
      { type: 'slice', cell: beginCell().storeAddress(Address.parse(owner)).endCell() },
    ]));
    return r.stack.readAddress();
  }

  async function jettonBalanceAt(jw: Address): Promise<bigint> {
    const state = await call(() => client.getContractState(jw));
    if (state.state !== 'active') return 0n; // never received this token
    const r = await call(() => client.runMethod(jw, 'get_wallet_data'));
    return r.stack.readBigNumber();
  }

  async function jettonBalance(master: string, owner: string): Promise<bigint> {
    return jettonBalanceAt(await jettonWalletOf(master, owner));
  }

  /**
   * v4 has one address. v5 index i is TON account i (its own key, path m/44'/607'/i') at subwallet 0,
   * so two receive addresses never share a public key.
   */
  function addressAt(seed: Uint8Array, index = 0): string {
    if (version === 'v4' && index !== 0) throw new Error('TON wallet v4 has a single address');
    return tonAddressFromPublicKey(tonPublicKey(seed, version === 'v4' ? 0 : index), version, mode, 0);
  }

  const gramBalance = (address: string) => call(() => client.getBalance(Address.parse(address)));

  return {
    chain: 'ton',
    // Wallet v5 keeps one address per subwallet number, so it can hand out a fresh address per payment.
    // Wallet v4 has a single address and cannot rotate.
    multiAddress: version === 'w5',
    // TON asks the network about every address, so look only a little ahead after a restore.
    discoveryLookahead: 2,
    deriveAddress: addressAt,
    deriveAddresses(seed, indexes) {
      return indexes.map((i) => addressAt(seed, i));
    },
    // v0.7.0/v0.7.1 handed out subwallet numbers of account 0. Those addresses are linked to each
    // other on-chain, so they are no longer offered - but they stay spendable, under "old address".
    deriveLegacyAddresses(seed, subwallets) {
      if (version !== 'w5') return [];
      const pub = tonPublicKey(seed, 0);
      return subwallets.map((n) => tonAddressFromPublicKey(pub, version, mode, n));
    },
    /** True once this address was ever used, so a restored phrase can find rotated addresses. */
    async hasHistory(address) {
      const txs = await call(() => client.getTransactions(Address.parse(address), { limit: 1, archival: false }));
      return txs.length > 0;
    },
    validateAddress(address) {
      try {
        const p = Address.parseFriendly(address);
        return p.address.workChain === 0 || p.address.workChain === -1;
      } catch {
        return false;
      }
    },
    async getHistory(coin, addresses) {
      // One request per address (toncenter spaces them out), then merged newest first.
      const mine = addresses.map((a) => Address.parse(a));
      if (coin.contract) {
        const v3 = cfg.toncenter.replace('/api/v2/jsonRPC', '/api/v3');
        const lists: HistoryItem[][] = [];
        for (const me of mine) {
          const r = await call(() =>
            getJson<any>(`${v3}/jetton/transfers?owner_address=${me.toRawString()}&jetton_master=${coin.contract}&limit=25&offset=0&sort=desc`),
          );
          lists.push(parseJettonTransfers(r, me));
        }
        return mergeHistory(lists);
      }
      const lists: HistoryItem[][] = [];
      for (const me of mine) {
        const txs = await call(() => client.getTransactions(me, { limit: 25, archival: false }));
        lists.push(txs.map((t) => gramHistoryItem(t, me)).filter((h): h is HistoryItem => !!h));
      }
      return mergeHistory(lists);
    },
    async getBalance(coin, address) {
      return coin.contract ? jettonBalance(coin.contract, address) : gramBalance(address);
    },
    // One request for all our TON addresses instead of 1 (GRAM) or 3 (USDT) per address.
    async getBalances(coin, addresses) {
      if (!addresses.length) return [];
      const batch = coin.contract ? await jettonBalances(coin.contract, addresses) : await gramBalances(addresses);
      if (batch) return batch;
      const out: bigint[] = [];
      for (const a of addresses) out.push(coin.contract ? await jettonBalance(coin.contract, a) : await gramBalance(a));
      return out;
    },
    async prepare(draft: SendDraft): Promise<Prepared> {
      const parsed = Address.parseFriendly(draft.to);
      const memo = draft.memo?.trim() || undefined;
      if (memo && memo.length > 120) throw new Error('Memo is too long (max 120 characters)');
      const notes: string[] = [];
      if (parsed.isTestOnly !== (mode === 'testnet')) notes.push('Warning: this address is marked for a different network (testnet vs mainnet).');
      if (!memo) notes.push(`No memo. Exchanges usually require a memo for ${draft.coin.symbol} deposits.`);
      // One TON transfer is signed by a single wallet contract, so it has to come from one of our
      // addresses on its own. Pick the one that can pay for it and say which one that is.
      const sources = draft.sources.length ? draft.sources : [{ index: 0, address: draft.from }];
      // Old rotated addresses are named as such, so "address #2" always means the current one.
      const name = (s: SourceAddress) => s.label ?? `address #${s.index}`;
      const Name = (s: SourceAddress) => name(s).replace(/^./, (c) => c.toUpperCase());
      const many = sources.length > 1;

      if (draft.coin.contract) {
        // Each of our addresses has its own USDT wallet, so the tokens can only leave the address that holds them.
        const master = draft.coin.contract;
        // Slow but always right: ask every one of our token wallets on the chain itself.
        const scanChain = async (): Promise<{ src: SourceAddress; jw: Address; bal: bigint }[]> => {
          const out: { src: SourceAddress; jw: Address; bal: bigint }[] = [];
          for (const s of sources) {
            const jw = await jettonWalletOf(master, s.address);
            const bal = await jettonBalanceAt(jw);
            if (bal > 0n) out.push({ src: s, jw, bal });
          }
          return out;
        };
        // Fast path: toncenter's index answers for all our addresses in one request. The token
        // wallet we send from is still asked on the chain, because the index can briefly lag.
        const batch = await jettonBalances(master, sources.map((s) => s.address));
        let held: { src: SourceAddress; jw: Address; bal: bigint }[] = [];
        if (batch) {
          const pre = pickJettonSource(
            sources.map((src, i) => ({ src, bal: batch[i] })).filter((h) => h.bal > 0n),
            draft.amount,
            !!draft.max,
          );
          if (pre) {
            const jw = await jettonWalletOf(master, pre.src.address);
            const bal = await jettonBalanceAt(jw);
            const ok = draft.max ? bal > 0n : bal >= draft.amount;
            if (ok) held = [{ src: pre.src, jw, bal }];
          }
        }
        if (!held.length) held = await scanChain();
        if (!held.length) throw new Error(`No ${draft.coin.symbol} to send`);
        const biggest = held.reduce((a, b) => (b.bal > a.bal ? b : a));
        const pick = pickJettonSource(held, draft.amount, !!draft.max);
        if (!pick) {
          throw new Error(
            `Not enough ${draft.coin.symbol} in one address: ${name(biggest.src)} holds ` +
              `${fmtUnits(biggest.bal, draft.coin.decimals)}. A TON token transfer can only come from the address that holds the tokens.`,
          );
        }
        const amount = draft.max ? pick.bal : draft.amount;
        if (many) notes.push(`Sends from ${name(pick.src)}: a TON transfer leaves one address at a time.`);
        if (draft.max) notes.push(`Sends your whole ${draft.coin.symbol} balance of ${name(pick.src)}.`);
        const gram = await gramBalance(pick.src.address);
        if (gram < JETTON_GAS + TON_FEE_RESERVE) {
          throw new Error(
            `${Name(pick.src)} needs about 0.065 GRAM to pay the network fee for a USDT transfer ` +
              `(it holds ${fmtUnits(gram, 9)} GRAM).`,
          );
        }
        const body = jettonTransferBody({
          amount,
          to: parsed.address,
          responseTo: Address.parse(draft.from),
          memo,
          queryId: BigInt(Date.now()),
        });
        const back = readJettonTransferBody(body); // preview is read from the body we will sign
        notes.push('0.05 GRAM is attached to pay token gas; the unused part comes back to you.');
        return {
          preview: {
            network: cfg.label,
            to: back.to.toString({ ...fmtOpts, bounceable: parsed.isBounceable }),
            amount: back.amount,
            amountSymbol: draft.coin.symbol,
            amountDecimals: draft.coin.decimals,
            fee: JETTON_GAS + TON_FEE_RESERVE,
            feeSymbol: 'GRAM',
            feeDecimals: 9,
            memo: back.memo,
            notes,
          },
          unsigned: { kind: 'jetton', jettonWallet: pick.jw.toString(), body: body.toBoc().toString('base64'), from: pick.src.address, ...tonSigningKey(pick.src) } satisfies Unsigned,
        };
      }

      // One request for all our addresses (toncenter's index), and when that says there is not
      // enough, the wallets themselves are asked before saying no - the index can lag behind a
      // fresh deposit.
      let held: { src: SourceAddress; bal: bigint }[] = [];
      const enough = (h: { src: SourceAddress; bal: bigint }[]) =>
        h.reduce((a, b) => a + b.bal, 0n) > 0n &&
        (!!draft.max || pickGramSource(h, draft.amount, false, TON_FEE_RESERVE).bal >= draft.amount + TON_FEE_RESERVE);
      const batchBal = sources.length > 1 ? await gramBalances(sources.map((s) => s.address)) : undefined;
      if (batchBal) held = sources.map((src, i) => ({ src, bal: batchBal[i] }));
      if (!batchBal || !enough(held)) {
        const exact: { src: SourceAddress; bal: bigint }[] = [];
        for (const s of sources) exact.push({ src: s, bal: await gramBalance(s.address) });
        held = exact;
      }
      const total = held.reduce((a, b) => a + b.bal, 0n);
      if (total <= 0n) throw new Error('No GRAM to send');
      const pick = pickGramSource(held, draft.amount, !!draft.max, TON_FEE_RESERVE);
      if (!draft.max && pick.bal < draft.amount + TON_FEE_RESERVE) {
        throw new Error(
          `Not enough GRAM in one address: ${name(pick.src)} holds ${fmtUnits(pick.bal, 9)} GRAM.` +
            (total > pick.bal
              ? ` Your addresses together hold ${fmtUnits(total, 9)} GRAM, but a TON transfer is signed by one address at a time.`
              : ''),
        );
      }
      const gram = pick.bal;
      const amount = draft.max ? gram - TON_FEE_RESERVE : draft.amount;
      if (amount <= 0n) throw new Error('Not enough GRAM to cover the network fee');
      if (many) notes.push(`Sends from ${name(pick.src)}: a TON transfer comes from one address at a time.`);
      if (draft.max) {
        notes.push('Sends your entire GRAM balance. The receiver gets it minus the actual network fee (the amount shown is an estimate).');
        if (many) notes.push(`That is the whole balance of ${name(pick.src)}, not of your other addresses.`);
        notes.push('Warning: your TON wallet will be empty, so you cannot move USDT on TON until you add some GRAM again.');
      }
      notes.push(parsed.isBounceable ? 'Bounceable address: if the receiver wallet is not active, funds return to you.' : 'Non-bounceable address.');
      notes.push('Network fee is an estimate; unused fee stays in your wallet.');
      return {
        preview: {
          network: cfg.label,
          to: draft.to,
          amount,
          amountSymbol: draft.coin.symbol,
          amountDecimals: 9,
          fee: TON_FEE_RESERVE,
          feeSymbol: 'GRAM',
          feeDecimals: 9,
          memo,
          notes,
        },
        unsigned: {
          kind: 'gram',
          to: draft.to,
          bounce: parsed.isBounceable,
          value: draft.max ? 0n : amount,
          memo,
          from: pick.src.address,
          ...tonSigningKey(pick.src),
          all: !!draft.max,
        } satisfies Unsigned,
      };
    },
    async signAndBroadcast(prepared, seed) {
      const u = prepared.unsigned as Unsigned;
      const priv = deriveEd25519(seed, tonKeyPath(u.keyIndex));
      const kp = keyPairFromSeed(Buffer.from(priv));
      wipe(priv);
      try {
        const wallet = tonWallet(kp.publicKey, version, mode, u.subwallet);
        if (wallet.address.toString(fmtOpts) !== u.from) throw new Error('Key does not match sending address');
        // Step by step (each through the queue) instead of the library's burst of calls.
        const state = await call(() => client.getContractState(wallet.address));
        const deployed = state.state === 'active';
        const seqno = deployed ? (await call(() => client.runMethod(wallet.address, 'seqno'))).stack.readNumber() : 0;
        const message =
          u.kind === 'gram'
            ? internal({ to: u.to, value: u.value, bounce: u.bounce, body: u.memo })
            : internal({ to: Address.parse(u.jettonWallet), value: JETTON_GAS, bounce: true, body: Cell.fromBase64(u.body) });
        const boc = buildExternalBoc(wallet, kp.secretKey, seqno, deployed, message, u.kind === 'gram' && u.all);
        await call(() => client.sendFile(boc));
        // TON has no tx hash until the message is processed; return seqno as a reference.
        return `seqno:${seqno}`;
      } finally {
        kp.secretKey.fill(0);
      }
    },
    explorerTx: (h) => (/^[0-9a-f]{64}$/i.test(h) ? `${cfg.explorer}/transaction/${h}` : `${cfg.explorer}`),
    explorerAddress: (a) => `${cfg.explorer}/${a}`,
  };
}

// ---------- history (exported for tests) ----------
const friendly = (a: Address | null | undefined) => (a ? a.toString({ bounceable: false, urlSafe: true }) : undefined);

export function gramHistoryItem(tx: Transaction, me: Address): HistoryItem | null {
  const hash = tx.hash().toString('hex');
  const time = tx.now * 1000;
  const fee = tx.totalFees.coins;
  const outs = [...tx.outMessages.values()].filter((m) => m.info.type === 'internal');
  const sent = outs.reduce((s, m) => s + (m.info.type === 'internal' ? m.info.value.coins : 0n), 0n);
  const inInfo = tx.inMessage?.info;
  const aborted = tx.description.type === 'generic' && (tx.description as any).aborted === true;
  if (outs.length) {
    const dest = outs[0].info.type === 'internal' ? outs[0].info.dest : undefined;
    const toSelf = dest && dest.equals(me);
    return { hash, time, direction: toSelf ? 'self' : 'out', amount: sent, counterparty: friendly(dest), fee, status: aborted ? 'failed' : 'confirmed' };
  }
  if (inInfo?.type === 'internal' && inInfo.value.coins > 0n) {
    return { hash, time, direction: 'in', amount: inInfo.value.coins, counterparty: friendly(inInfo.src), status: 'confirmed' };
  }
  return null; // e.g. a deploy with no value moved
}

export function parseJettonTransfers(r: any, me: Address): HistoryItem[] {
  const parse = (a?: string) => {
    try {
      return a ? Address.parse(a) : undefined;
    } catch {
      return undefined;
    }
  };
  return (Array.isArray(r?.jetton_transfers) ? r.jetton_transfers : []).map((t: any) => {
    const src = parse(t.source);
    const dst = parse(t.destination);
    const outgoing = !!src && src.equals(me);
    return {
      hash: t.transaction_hash ? base64ToHex(t.transaction_hash) : '',
      time: Number(t.transaction_now ?? 0) * 1000,
      direction: outgoing && dst?.equals(me) ? 'self' : outgoing ? 'out' : 'in',
      amount: BigInt(t.amount ?? 0),
      counterparty: friendly(outgoing ? dst : src),
      status: t.transaction_aborted ? 'failed' : 'confirmed',
    } satisfies HistoryItem;
  });
}
