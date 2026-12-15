# KASH MONI VAULT: rules for AI assistants

Personal, non-custodial, multi-chain wallet. Send and receive only.
Targets: Chrome extension (Manifest V3) and Android APK (Capacitor). One TypeScript package.
Read README.md first. Change only what you are asked to change.

## Hard rules: never break these

1. Never log, print, display in errors, or send over the network the seed phrase, private keys, the password, or the vault key. No `console.*` in `src/core` or `src/chains` (CI enforces this).
2. No custom cryptography. Keys, curves, hashing and KDFs come only from `@scure/bip39`, `@scure/bip32`, `@scure/base`, `@noble/curves`, `@noble/hashes`, WebCrypto (AES-GCM), `@scure/btc-signer`, `viem` serialization and `@ton/*`. Transaction encoders we wrote (Kaspa, Tron) must stay cross-checked against an independent implementation in tests.
3. The seed exists unencrypted only inside `withSeed()` / derivation, and is wiped afterwards. Never store it in localStorage, IndexedDB, cookies, files or chrome.storage unencrypted. Never turn a private key into a string.
4. Money is always `bigint` in the smallest unit. Never `number` or floats for amounts or fees.
5. Add no dependency without asking first. Pin exact versions (CI enforces this).
6. No remote code: no CDN scripts, no `eval`, no `new Function`, no remote pages in the WebView.
7. Network requests go only to hosts in `src/core/networks.ts`. Changing a host means updating the CSP in `index.html` and `extension/manifest.json` too (a test enforces this). No analytics or telemetry.
11. Never accept a transaction built by an API for signing. Build it on the device and read the preview back from it.
8. The confirm screen is built from the prepared (unsigned) transaction, and `Send.tsx` must keep the check that it matches the user's input.
9. Every send passes the checks in `src/core/safety.ts` and requires the password again (or, in the Android app, the fingerprint prompt that releases the vault key from the BiometricVault Keystore plugin: `withSeedByFingerprint()`). Showing the recovery phrase and changing the password always need the password itself.
10. Receive addresses are re-derived from the seed at unlock. Never read them from localStorage.
11. Extra receive addresses come only from `moreReceiveAddresses()` in `core/wallet.ts` (password -> `withSeed` -> adapter), and live in the unlocked session. `receiveIndex` in prefs is just a counter; changing it must never silently move a user back to an address they already gave out.

## How to work

- Write tests first. Done means `npm run lint:security && npm run typecheck && npm test` pass.
- New derivation or signing code must be checked against an independent implementation (vectors in `test/fixtures.ts`).
- Mark functions that touch keys, signing, transaction building or address validation with `SECURITY-REVIEW` so the owner reads them line by line.
- Use testnet during development. Never put a real seed anywhere in the repo; only the public `abandon ... about` phrase.
- If a rule conflicts with a request, stop and ask.

## Naming

The TON coin is called Gram in the UI. Code, libraries and APIs still say TON.
