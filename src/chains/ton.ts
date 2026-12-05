// SECURITY-REVIEW: TON (Gram) adapter. SLIP-10 ed25519 key at m/44'/607'/0' (Trust Wallet layout).
import { Address, Cell, SendMode, TonClient, WalletContractV4, WalletContractV5R1, beginCell, external, internal, storeMessage, type MessageRelaxed } from '@ton/ton';
import { keyPairFromSeed } from '@ton/crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { deriveEd25519 } from '../core/keys';
import { wipe } from '../core/bytes';
import { net, PATHS } from '../core/networks';
import type { ChainAdapter, HistoryItem, NetworkMode, Prepared, SendDraft, TonWalletVersion } from '../core/types';
import type { Transaction } from '@ton/core';
import { getJson } from './http';
import { base64ToHex } from './history';

/** Upper bound we reserve for TON network fees when checking balance. */
export const TON_FEE_RESERVE = 15_000_000n; // 0.015 GRAM
/** GRAM attached to a jetton (USDT) transfer to pay its gas. Unused part is refunded. */
export const JETTON_GAS = 50_000_000n; // 0.05 GRAM
const JETTON_TRANSFER_OP = 0x0f8a7ea5;

/**
 * toncenter allows about 1 request per second without an API key and answers 429 beyond that.
 * Every TON request goes through this queue: one at a time, spaced out, retried on 429 only.
 */
export function createTonQueue(spacingMs = 1100, retries = 4, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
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



export function tonWallet(publicKey: Uint8Array, version: TonWalletVersion, mode: NetworkMode) {
  const pk = Buffer.from(publicKey);
  if (version === 'v4') return WalletContractV4.create({ workchain: 0, publicKey: pk });
  return WalletContractV5R1.create({
    publicKey: pk,
    walletId: {
      networkGlobalId: net(mode, 'ton').globalId,
      context: { walletVersion: 'v5r1', workchain: 0, subwalletNumber: 0 },
    },
  });
}

export function tonAddressFromPublicKey(publicKey: Uint8Array, version: TonWalletVersion, mode: NetworkMode): string {
  return tonWallet(publicKey, version, mode).address.toString({
    bounceable: false,
    urlSafe: true,
    testOnly: mode === 'testnet',
  });
}

const queues = new Map<string, ReturnType<typeof createTonQueue>>();
function queueFor(endpoint: string) {
  let q = queues.get(endpoint);
  if (!q) queues.set(endpoint, (q = createTonQueue()));
  return q;
}

type Unsigned =
  | { kind: 'gram'; to: string; bounce: boolean; value: bigint; memo?: string; from: string; all: boolean }
  | { kind: 'jetton'; jettonWallet: string; body: string; from: string };

export function tonAdapter(mode: NetworkMode, version: TonWalletVersion): ChainAdapter {
  const cfg = net(mode, 'ton');
  const client = new TonClient({ endpoint: cfg.toncenter, timeout: 15000 });
  const call = queueFor(cfg.toncenter);
  const fmtOpts = { bounceable: false, urlSafe: true, testOnly: mode === 'testnet' };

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

  const gramBalance = (address: string) => call(() => client.getBalance(Address.parse(address)));

  return {
    chain: 'ton',
    multiAddress: false,
    deriveAddress(seed) {
      const priv = deriveEd25519(seed, PATHS.ton);
      try {
        return tonAddressFromPublicKey(ed25519.getPublicKey(priv), version, mode);
      } finally {
        wipe(priv);
      }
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
      const me = Address.parse(addresses[0]);
      if (coin.contract) {
        const v3 = cfg.toncenter.replace('/api/v2/jsonRPC', '/api/v3');
        const r = await call(() =>
          getJson<any>(`${v3}/jetton/transfers?owner_address=${me.toRawString()}&jetton_master=${coin.contract}&limit=25&offset=0&sort=desc`),
        );
        return parseJettonTransfers(r, me);
      }
      const txs = await call(() => client.getTransactions(me, { limit: 25, archival: false }));
      return txs.map((t) => gramHistoryItem(t, me)).filter((h): h is HistoryItem => !!h);
    },
    async getBalance(coin, address) {
      return coin.contract ? jettonBalance(coin.contract, address) : gramBalance(address);
    },
    async prepare(draft: SendDraft): Promise<Prepared> {
      const parsed = Address.parseFriendly(draft.to);
      const gram = await gramBalance(draft.from);
      const memo = draft.memo?.trim() || undefined;
      if (memo && memo.length > 120) throw new Error('Memo is too long (max 120 characters)');
      const notes: string[] = [];
      if (parsed.isTestOnly !== (mode === 'testnet')) notes.push('Warning: this address is marked for a different network (testnet vs mainnet).');
      if (!memo) notes.push(`No memo. Exchanges usually require a memo for ${draft.coin.symbol} deposits.`);

      if (draft.coin.contract) {
        const jw = await jettonWalletOf(draft.coin.contract, draft.from);
        const tokenBal = await jettonBalanceAt(jw);
        const amount = draft.max ? tokenBal : draft.amount;
        if (amount <= 0n) throw new Error(`No ${draft.coin.symbol} to send`);
        if (tokenBal < amount) throw new Error(`Not enough ${draft.coin.symbol}`);
        if (draft.max) notes.push(`Sends your whole ${draft.coin.symbol} balance.`);
        if (gram < JETTON_GAS + TON_FEE_RESERVE) throw new Error('You need about 0.065 GRAM to pay the network fee for a USDT transfer');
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
          unsigned: { kind: 'jetton', jettonWallet: jw.toString(), body: body.toBoc().toString('base64'), from: draft.from } satisfies Unsigned,
        };
      }

      const amount = draft.max ? gram - TON_FEE_RESERVE : draft.amount;
      if (amount <= 0n) throw new Error('Not enough GRAM to cover the network fee');
      if (!draft.max && gram < amount + TON_FEE_RESERVE) throw new Error('Not enough GRAM for amount plus network fee (about 0.015)');
      if (draft.max) {
        notes.push('Sends your entire GRAM balance. The receiver gets it minus the actual network fee (the amount shown is an estimate).');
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
        unsigned: { kind: 'gram', to: draft.to, bounce: parsed.isBounceable, value: draft.max ? 0n : amount, memo, from: draft.from, all: !!draft.max } satisfies Unsigned,
      };
    },
    async signAndBroadcast(prepared, seed) {
      const u = prepared.unsigned as Unsigned;
      const priv = deriveEd25519(seed, PATHS.ton);
      const kp = keyPairFromSeed(Buffer.from(priv));
      wipe(priv);
      try {
        const wallet = tonWallet(kp.publicKey, version, mode);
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
