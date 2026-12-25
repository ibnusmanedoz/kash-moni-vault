# KASH MONI VAULT

A personal, non-custodial, multi-chain wallet for **Android (APK)** and **Chrome (extension)**.
Send and receive only. No swaps, no dApp connections, no servers, no accounts.

> **Public source notice (Dec 2026).** This repository is published so that reviewers and
> employers can read the code. It is personal software, not an audited product: there is no
> licence (all rights reserved), no warranty and no support. Never use the test phrase from
> `test/fixtures.ts` for real funds — it is the public BIP-39 test vector. A copy of this app
> from anywhere other than the releases on this repository is not mine; check the signing
> certificate printed by the build before installing an APK.

| Coin | Network | Address | Derivation path |
| --- | --- | --- | --- |
| BTC | Bitcoin (native SegWit, bc1q) | new address on request | m/84'/0'/0'/0/i |
| DASH | Dash (X...) | new address on request | m/44'/5'/0'/0/i |
| KAS | Kaspa | new address on request | m/44'/111111'/0'/0/i |
| ETH, POL, BNB, ETH on Arbitrum | Ethereum, Polygon, BNB Chain, Arbitrum One | one 0x address for all four | m/44'/60'/0'/0/0 |
| TRX | Tron (T...) | one permanent address | m/44'/195'/0'/0/0 |
| GRAM | TON, wallet W5 or v4R2 | new address per payment on W5 (one on v4R2) | m/44'/607'/0' (SLIP-10 ed25519) |

**USDT on six networks** (shown as separate rows, each labelled with its network):

| Network | Contract | Fee paid in |
| --- | --- | --- |
| Tron (TRC-20) | TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t | TRX |
| BNB Chain (BEP-20) | 0x55d398326f99059fF775485246999027B3197955 | BNB |
| TON (jetton) | EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs | GRAM |
| Polygon (USDT0) | 0xc2132D05D31c914a87C6611C10748AEb04B58e8F | POL |
| Arbitrum One (USDT0) | 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9 | ETH |
| Ethereum (ERC-20) | 0xdAC17F958D2ee523a2206206994597C13D831ec7 | ETH |

### Prices in USD or Naira

Every balance, the portfolio total, the coin screen, the amount you type and the confirm screen
(amount, fee, total) also show their value in **US Dollars** or **Naira**. Switch on the home
screen or in Settings. Prices come from CoinGecko's public API, refresh every 2 minutes, and are
cached so the last known price still shows offline (marked as such). CoinGecko's naira price
follows the market FX rate, which can differ from local P2P rates. Prices are for display only:
they never change what is sent. Testnet coins show no value.

### Activity and Max

- **Activity:** each coin screen lists recent transactions (received, sent, pending, failed) with
  their value; tap one to open it in the explorer. Sources: mempool.space (BTC), Insight (Dash),
  api.kaspa.org (Kaspa), Blockscout (Ethereum, Polygon, Arbitrum), TronGrid (Tron), toncenter
  (TON). **BNB Chain** has no free history API any more, so its coins link to BscScan instead.
- **Max:** tap **Max** (or your balance) on the send screen to send everything. Native coins take
  the network fee out of the amount; tokens (USDT) send the whole token balance and the fee is paid
  in the network's own coin. BTC and Dash spend every coin from every receive address into one
  output. Max GRAM empties the TON wallet completely (you are warned, since USDT on TON then can't
  move until you add GRAM). The confirm screen always shows the exact amount and fee.

### Order and QR codes

- **Home order:** coins holding money come first, biggest USD value at the top (whatever display
  currency you picked), then coins with a balance but no price, then empty coins.
- **Receive:** every coin screen shows the address as a QR code.
- **Send:** tap the QR button next to the address (or "Scan QR") to scan with the camera, or pick a
  picture/screenshot of a QR code. Plain addresses and payment links are understood
  (`bitcoin:...?amount=`, `dash:`, `tron:`, `kaspa:...?amount=`, `ton://transfer/...?amount=&text=`,
  and Ethereum-style `ethereum:...@chainId` including token links). A code for another chain or
  token is refused. Scanning only fills the form; every send check still runs on Review.
- QR images are decoded on the device by **jsQR 1.4.0** (Apache-2.0, no dependencies, no network).
- Android asks for camera permission the first time you scan. In the Chrome extension the popup
  can't show the camera prompt: use **Open wallet in a tab**, or pick a screenshot instead.

### Constant or changing addresses?

- **Account chains** (EVM, Tron) have one permanent address. Every coin and token on that chain
  uses it, so there is no "new address" button there.
- **TON wallet W5** hands out a fresh address per payment, and each one is its own account with its
  own ed25519 key (path `m/44'/607'/i'`), so on-chain they look like unrelated wallets: no shared
  public key, nothing to group them by. Your phrase still controls all of them. TON v4R2 has one
  permanent address; the version is chosen in Settings (W5 by default). Address #1, #2, ... from
  version 0.7.0/0.7.1 (subwallet numbers of account 0) are no longer offered, but the app still
  watches them and can spend what is on them ("old address #n").
- **UTXO chains** (BTC, Dash, Kaspa) can use a fresh address per payment for privacy. Tap
  **New receive address** on the coin screen. Old addresses keep working forever; the balance
  adds them all up; sends can spend from all of them; change returns to address #0. A TON transfer
  is signed by one wallet at a time, so it goes from the address that holds enough and the app tells
  you which one. After restoring a phrase, the app checks a few addresses ahead on every
  refresh and moves up automatically if they were used. 10 unused addresses are ready right after
  unlocking, 5 on TON (each TON address costs a network query). When they run out the button
  becomes **Get more receive addresses**, which asks for your password once and makes 20 more (5 on
  TON) from your recovery phrase - so you never have to lock and unlock again.

The same recovery phrase gives the same addresses on the phone and in Chrome, and in Trust Wallet
(BTC, EVM chains, Tron, TON, Dash) and Kaspa wallets that use the standard paths.

---

## 1. Build it on GitHub (no computer setup needed)

1. Create a **private** repository on GitHub.
2. Upload this folder's contents (not the zip itself):
   - **Easiest:** GitHub Desktop or `git`:
     ```bash
     cd kash-moni-vault
     git init && git add -A && git commit -m "KASH MONI VAULT"
     git branch -M main
     git remote add origin https://github.com/<you>/<repo>.git
     git push -u origin main
     ```
   - **Web upload:** GitHub accepts up to 100 files per upload. Upload in two batches:
     first everything **except** the `android` folder, then the `android` folder.
     Make sure the hidden `.github` folder and `.gitignore` are included
     (on a Mac press Cmd+Shift+. in Finder to see them). If `.github` will not upload, use
     *Add file > Create new file*, name it `.github/workflows/build.yml` and paste the file's contents.
3. Open the **Actions** tab. The "Build KASH MONI VAULT" workflow runs automatically
   (or click *Run workflow*). It takes about 6 to 10 minutes.
4. When it is green, open the run and download the artifact **kash-moni-vault-build-N**. It contains:
   - `kash-moni-vault-N.apk` (or `...-debug.apk`) for Android
   - `kash-moni-vault-extension.zip` for Chrome
   - `SHA256SUMS.txt`

The workflow runs the security lint, type check and all unit tests before building. If any test fails, no APK is made.

### Set up your release signing key (do this before storing real money)

Without it, CI builds a **debug** APK signed with a random key that changes every run. Android
will refuse to update it over the previous install, and uninstalling **deletes the wallet from the
phone** (you would restore from your phrase).

1. On any computer with Java: `bash scripts/make-keystore.sh`
2. In GitHub: *Settings > Secrets and variables > Actions > New repository secret*, add
   `KMV_KEYSTORE_BASE64`, `KMV_KEYSTORE_PASSWORD`, `KMV_KEY_ALIAS` (`kmv`), `KMV_KEY_PASSWORD`.
3. Re-run the workflow. You now get a signed `kash-moni-vault-N.apk` that updates in place.
4. Keep `kmv-release.jks` and its password offline with your seed backup. Delete `kmv-release.base64.txt`.

Optional: push a tag (`git tag v0.1.0 && git push --tags`) to attach the files to a GitHub Release.

## 2. Install

**Android:** copy the APK to the phone, open it, allow "Install unknown apps" for your file
manager when asked. Check the APK's SHA-256 against `SHA256SUMS.txt` if you moved it around.

**Chrome:** unzip `kash-moni-vault-extension.zip` into a folder you will keep. Go to
`chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, choose the folder.
Pin it from the puzzle icon. To update, replace the folder contents and click the reload icon
(keep the same folder path so Chrome keeps your wallet data).

**Same wallet on both:** create the wallet on one device, write down the phrase, then choose
"I already have a recovery phrase" on the other. Addresses will match.

## 3. Before you move real funds

1. **Settings > Network > Testnet.** Get free test coins from faucets (Sepolia, Arbitrum Sepolia,
   Polygon Amoy, BNB testnet, Bitcoin testnet4, Tron Nile, TON testnet, Kaspa testnet-10,
   Dash testnet) and do a full receive + send on each chain. Testnet shows native coins only.
2. **Cross-wallet check:** import the *same throwaway phrase* into Trust Wallet (BTC, EVM, Tron,
   Gram, Dash) and a Kaspa wallet. Every address must match. For Gram, compare both W5 and v4R2.
3. **USDT:** send a small amount of USDT on each network you plan to use, and keep some of that
   network's native coin for fees.
4. Send a small amount on mainnet first.

## 4. Security model

- The recovery phrase is encrypted with your password: **Argon2id** (64 MiB, 3 passes) then
  **AES-256-GCM**, header bound as authenticated data. Nothing secret is stored in plain text.
- **Android:** the encrypted vault is wrapped again with an AES key in the **Android Keystore**
  (StrongBox when available). Screenshots and screen recording are blocked (FLAG_SECURE).
  App backups and device transfer are disabled. HTTPS only, system CAs only.
- **Chrome:** vault in `chrome.storage.local` (encrypted). Unlocked state lives in
  `chrome.storage.session` (memory only, holds public addresses, never keys). No content scripts,
  so websites cannot see or talk to the wallet. Strict CSP: no remote code, network only to the
  listed API hosts.
- **Fingerprint (Android only):** Settings > Fingerprint > Turn on asks for your password once, then
  the vault key is wrapped by an AES-256-GCM Android Keystore key that needs a fingerprint match for
  every use (`BiometricVaultPlugin.java`, `androidx.biometric`). With it on, the unlock screen and the
  send confirmation offer a fingerprint instead of the password, and **Get more receive addresses**
  can use it too. Showing the recovery phrase and changing the password always need the password;
  changing the password turns fingerprint off. A new fingerprint enrolled on the phone invalidates the
  Keystore key, so fingerprint stops working until you turn it on again (the password is the fallback).
- **Every send asks for the password again** (or the fingerprint, see above). The seed is decrypted only for that signature,
  then wiped. Addresses are re-derived from the seed at every unlock, so a tampered cache cannot
  swap your receive address.
- **Tron transactions are built on the device** (protobuf encoder checked byte-for-byte against
  TronWeb), so a hostile Tron API cannot change the recipient or amount.
- **Dash** inputs carry the full previous transaction, so the amounts being spent are verified
  against their transaction IDs before signing.
- **Send checks:** address format and checksum per chain, wrong-chain detection, first-time
  address warning, address-poisoning detection, EVM same-address-many-networks reminder,
  TON memo prompt, balance + fee check. The confirm screen is read back from the built
  transaction; if it does not match what you typed, nothing is sent.
- Auto-lock after 5, 15, 30, 60, 240 or 480 minutes idle (30 by default; pick one in Settings), and on
  Android after 2 minutes in the background.
- Extension: the ⧉ button on the home screen opens the wallet in a full browser tab, so it stays open
  when the popup would close. The popup and the tab share one login and lock together.
- Every dependency is pinned to an exact version. CI fails on `console.*` in key code,
  `eval`, remote scripts, or unpinned packages.

### Tests (run with `npm test`)

Key derivation is checked against values computed by an **independent implementation**
(Python `hashlib` + `bip_utils`) and published specs: BIP-39 official vector, BIP-32 vector 1,
BIP-84 example address, the well-known ETH address of the `abandon ... about` phrase, TON SLIP-10
keys, Tron and Dash addresses, and second receive addresses for BTC, Dash and Kaspa. TON W5
rotated addresses (one account key per index) are checked against `@ton/ton` and a hand-built
v5r1 contract address, a signed transfer from address #3 is unpacked to prove it is signed by
account 3's key (and not account 0's), and the old subwallet addresses are pinned so they stay
recoverable. Tron
transactions match TronWeb byte for byte. BTC and Dash sends that spend from two receive
addresses are built and signed offline against a mock API, and each input is checked to carry the
right key. A test fails if any API host is missing from the CSP or the extension manifest. Kaspa address, sighash and transaction ID are cross-checked against the open-source OKX
Kaspa SDK: its signatures verify against our sighash and the tx IDs match. EVM signatures are
recovered back to the sender. Vault tests cover wrong password, tampered ciphertext and tampered
KDF parameters.

## 5. Limits of v0.1 (read these)

- **Not professionally audited.** It is careful, tested code, but treat it as new software.
  Keep large holdings on a hardware wallet.
- Biometric unlock exists on Android only (fingerprint/face through Android's BiometricPrompt); the extension is password-only.
- One address per chain, except a fresh one on request for BTC, Dash, Kaspa and TON W5 (like Trust
  Wallet's account chains, plus rotation).
- History opens in the block explorer instead of inside the app.
- TON: the reference shown after sending is the wallet `seqno`; check the explorer for the hash.
  Fee shown is a reserved maximum (0.015 GRAM); the real fee is lower. USDT on TON attaches
  0.05 GRAM for token gas and the unused part is refunded. Your USDT jetton wallet address is
  looked up from the USDT master contract through toncenter; a hostile API could at worst make
  you lose that 0.05 GRAM, never the USDT.
- Tron: USDT transfers burn TRX for energy (more when the receiver never held USDT). The app
  estimates it and refuses if your TRX is too low. Sending TRX to a never-used address costs
  about 1.1 TRX extra to activate it.
- Polygon and Arbitrum USDT were upgraded to USDT0 in 2025 with the same contract address.
  Exchanges still call it USDT; choose the matching network when depositing or withdrawing.
- Dash uses the public Insight API at insight.dash.org.
- Kaspa: sends below about 0.2 KAS are refused (Kaspa storage-mass rule). Change under 0.2 KAS
  is added to the fee, and the confirm screen tells you when that happens.
- CoinGecko (prices) sees only that prices were requested, not your addresses.
- Public API providers can see which addresses you query. Endpoints are in
  `src/core/networks.ts`; if you change one, also update the CSP in `index.html` and the
  `host_permissions` + CSP in `extension/manifest.json`.
- Tonkeeper phrases (TON-only format) are not supported; use a BIP-39 phrase.
- `npm audit` (Dec 2026) reports advisories in packages that do not reach keys:
  `tar` (used only by the Capacitor CLI at build time, on its own templates), `ws` (Node-only
  WebSocket library inside viem; the app uses HTTP), and `zod` inside `@ton/ton` (a hostile TON
  API could at worst crash the app). Re-check with `npm audit` when you update dependencies.

## 6. Develop

```bash
npm ci
npm test               # unit tests
npm run dev            # browser preview at localhost (DEV ONLY: vault in localStorage)
npm run build:extension
npm run build:android  # then open android/ in Android Studio, or ./gradlew assembleDebug
```

Requires Node 24+ and, for local Android builds, JDK 21 and the Android SDK.

```
src/core/      seed, derivation, vault, networks, safety checks, prefs
src/chains/    evm.ts, utxo.ts (BTC + Dash), tron.ts (+ tronCore.ts), ton.ts, kaspa.ts (+ kaspaCore.ts)
src/platform/  extension / android / dev storage
src/ui/        React screens
android/       Capacitor project + KeystoreVaultPlugin.java (device-bound vault wrap) + BiometricVaultPlugin.java (fingerprint gate)
extension/     manifest + icons
test/          vectors and signing tests
```

See `CLAUDE.md` for the rules any AI assistant must follow when changing this code.
