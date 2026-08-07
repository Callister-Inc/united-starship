# United Starship

**United Starship is a powerful EVM wallet that does exactly what you tell it.**
A full BIP-39 HD wallet - multiple accounts, import by Secret Recovery Phrase or by private key - with full control over every network, RPC endpoint and token it touches, and a token-approvals inspector that works on any chain you can reach. It is a from-scratch Manifest V3 Chrome extension, published by Callister Inc.

Point it at a local node, a fork, or a live chain: it connects to the RPC you configure and passes your calls through **verbatim**, cheat methods included. It does not substitute hosted data, does not apply address, network, or token blocklists, and does not quietly rewrite what you asked for.

> **Verify the RPC URL and chain ID before you connect or sign.**
> That is the responsibility that comes with this much control: no network, phishing, or allowance checks stand between you and the chain, so the endpoint and the chain you are signing against are yours to confirm. A permanent caution bar says so on every screen - popup, approval, and onboarding - and every approval screen shows the chain ID and RPC URL the request will be sent to. The wallet never claims to vet any of it for you.

## Power and control (and why that is different from MetaMask)

MetaMask is a consumer wallet, and it is good at that job.
It decides things on your behalf: it warns on or restricts unusual custom networks, it does not exist to pass arbitrary `anvil_*` or `tenderly_*` cheat RPCs straight through to your node, it layers on phishing, allowance, and scam heuristics, and it is not built for adding and discarding networks and tokens at speed.
Those decisions are the right default for most people. They are also a wall between you and the chain when you know exactly what you want to do.

United Starship is a full-featured wallet in its own right: a BIP-39 HD wallet with multiple accounts, import by Secret Recovery Phrase or by private key, a network switcher over a bundled catalog of common EVM networks, and a bundled token catalog.
What sets it apart is not a shorter feature list - it is that it gets out of your way:

- **Verbatim configured-RPC passthrough**, cheat and dev methods included (`anvil_*`, `hardhat_*`, `tenderly_*`, `evm_*`). Unknown methods are forwarded, not rejected.
- **Add any network and any token** - any chain ID (duplicates allowed, no reserved mainnet), any HTTP(S) RPC host, any ERC-20 address. No allowlist, no blocklist.
- **Sign against any chain** you select - local, forked, or live - with balances read straight from your RPC (no hosted balance/price API, even on chain 1).
- **Token approvals inspection and revocation on any chain you can reach**, including ones no public indexer has ever seen, because discovery is a chunked `eth_getLogs` sweep of your own RPC rather than a hosted indexer (see below).

The trade-off is stated plainly and permanently rather than hidden: a slim caution bar reading **"Verify the RPC URL and chain ID before you connect or sign. No network or phishing checks stand in the way."** sits on every popup, approval, and onboarding screen, and every approval screen names the chain ID and RPC URL the request is going to. What the wallet will not do is pretend to have checks it does not have.

By default it only claims `window.ethereum` when no other provider is present, so it **coexists with MetaMask through EIP-6963** (`inc.callister.unitedstarship`, `isMetaMask: false`) rather than replacing it. The provider is always reachable as `window.ussEthereum`.

## What this cut proves

- EIP-1193 `request`, event listeners, standard error codes, and opt-in legacy `window.ethereum` injection.
- EIP-6963 discovery as `inc.callister.unitedstarship` / “United Starship” with `isMetaMask: false` and `isUnitedStarship: true`.
- Coexistence with other wallets: `window.ethereum` is only set when absent. The provider is always available as `window.ussEthereum`; setting `localStorage['uss:legacy-provider']='true'` opts into taking the legacy slot on the next page load.
- `eth_getBalance` and ERC-20 `balanceOf` always go to the active configured RPC, including when `chainId` is `0x1`.
- Any HTTP(S) RPC, chain ID, duplicate chain ID, and ERC-20 address can be added. There is no known-token or known-network list.
- Unknown RPC methods are passed through verbatim, including `anvil_*`, `hardhat_*`, `tenderly_*`, and `evm_*` methods.
- BIP-39 HD wallet: create a new wallet with a 12- or 24-word Secret Recovery Phrase (shown once for backup behind an explicit "I've saved it" step, then a confirm step), derive account 0 at `m/44'/60'/0'/0/0`, and add more accounts at the next indices; the active account can be switched and connected dapps follow it.
- Import an existing HD wallet by Secret Recovery Phrase (BIP-39 checksum validated before anything is saved) or a standalone account by private key alongside the HD accounts, including the deterministic keys Anvil and Foundry print.
- Reveal the Secret Recovery Phrase and show any account's private key behind the passphrase; lock and unlock with the passphrase.
- All mnemonic generation, derivation, and signing use the audited viem library (which wraps `@scure/bip39` and `@scure/bip32`); the seed plus any imported private keys live in one AES-256-GCM vault (PBKDF2-SHA-256, 310,000 iterations), and the decrypted secrets exist only in offscreen-document memory, never in the service worker.
- EIP-1559 and legacy transaction signing with overridable fields, RPC-fetched nonce/gas/fees, `personal_sign`, and `eth_signTypedData_v4`.
- **Every network is configurable, bundled ones included.** A network holds a *list* of RPC endpoints and you select the live one (the MetaMask model: an endpoint is added or removed, never edited in place); its name, chain ID, symbol and explorer are editable whether it came from the bundled catalog or you added it. The catalog entry stays the default: fields you leave alone keep tracking it, fields you change are yours and survive a wallet update, and **Reset to default** puts a bundled network back. Point Ethereum Mainnet at your own node or a fork whenever you want.
- **An Activity tab** listing what this wallet sent from the active account on the active network, newest first, with status, amount and asset, counterparty, block and the transaction hash (copyable, with an explorer link where the network declares one). It is the wallet's own record of what it signed and broadcast, not the account's full chain history - that would need the indexer this wallet deliberately does not use. A send still in flight is flagged on the tab itself, so navigating away never loses track of an unconfirmed transaction.
- **Receive**, next to Send on the balance card: a QR of the active account, generated **inside the extension** (no QR service ever learns where you are being paid, and no remote image would survive the CSP anyway). It carries an EIP-681 payment URI (`ethereum:0x…@<chainId>`, chain id in decimal) so a mobile wallet gets the chain too, with a one-tap switch to a bare address for scanners that understand nothing else - and the screen always says which form the visible code carries. The network name, chain id and active endpoint sit beside it.

  The honest part: **a chain id does not identify a chain**. If the endpoint is demonstrably not the public chain its id claims - the node reports a fork point, or it is a loopback/private host - the screen says so plainly, explains that a scanning wallet would read `@1` as Ethereum Mainnet and could send **real funds** there, and pre-selects the address-only code, which asserts no chain at all. No warning appears for a local chain using its own chain id, or for your own node on a public chain: only concrete evidence of divergence earns one.
- **Auto-lock after inactivity**, defaulting to **13 minutes** and configurable down to a minute, up to an hour, or off entirely. The number is deliberate: Ethereum finality is ~12.8 minutes (two epochs), so a shorter timeout would lock the wallet while you are still watching a transaction you just sent finalise. Only using the wallet's own UI counts as activity - a dapp request does not hold it unlocked, because a page left open should not be able to keep your keys resident. Locking wipes the decrypted seed and private keys from the offscreen document (it is not a UI flag), and any dapp request that needs a key is then refused with a plain locked error rather than left hanging. There is a **Lock now** button beside the setting.
- **A refresh model that knows what an endpoint change invalidates.** `chainId` cannot identify a chain - a fork reports `0x1` while being something else - so chain-scoped data (balances, NFTs, approvals, transaction status) is keyed by the wallet's own network and invalidated when the selected endpoint changes; wallet-scoped data (accounts, and Sites, which are per origin) is never touched. Refresh re-reads only the cheap things and says what it re-read; the expensive log sweeps stay on their own Rescan button. After an endpoint change, sweep results are marked stale rather than shown as current, and a locally recorded transaction the new endpoint does not know is labelled "not found on this endpoint" instead of keeping a stale "Confirmed". The active endpoint is shown on the network pill, copyable under the balance, and on every approval screen - it is the only thing that says which chain you are really on.
- **An explicit balance refresh** on the balance card, which re-reads the native and token balances from the endpoint currently selected and says which one that is. It also runs automatically after a network edit or an endpoint change, so a new RPC is never showing figures read from the old one.
- **Send** the native coin, any watched ERC-20, and any ERC-721/ERC-1155 item you hold: recipient validation (shape plus EIP-55 checksum), a Max derived from the quote's own gas and fee numbers, a fee estimate and an exact-call review before signing, then pending → confirmed with the transaction hash and a balance re-read from chain. Amounts are scaled by the asset's own decimals and never pass through a float; more decimal places than the asset holds is refused rather than silently rounded.
- Explicit dapp approvals for connection, networks, tokens, transactions, and messages; connected-site revocation in the popup. The approval screen is a real review: origin, network name, chain ID and RPC URL, from/to/value/gas/fee, and the calldata decoded to a method name and named parameters where that can be done **locally** - anything else is shown as raw hex and labelled undecoded. `personal_sign` messages render as readable text when the bytes are valid printable UTF-8 and as hex when they are not; `eth_signTypedData_v4` shows the domain, primary type and message fields.
- Token approvals inspection and revocation from an **Approvals** tab: discover every ERC-20 allowance, ERC-721/ERC-1155 `ApprovalForAll` operator, single-item ERC-721 approval, and Permit2 allowance the active account has granted, then revoke individually or in a batch, or set an ERC-20/Permit2 allowance to an exact amount.
- An **NFTs** tab that discovers ERC-721 and ERC-1155 holdings the same RPC-only way: a chunked `eth_getLogs` sweep for incoming transfers, then a live `ownerOf` / `balanceOf` so only what is still held is listed, plus add-by-contract-address as the reliable manual path and `safeTransferFrom` to send an item. Artwork is rendered **only when it is stored on chain** as a `data:` URI - an image hosted off chain (HTTP, IPFS, Arweave) is never fetched and never rewritten to a public gateway, and those items show their metadata and a copyable URI instead of a broken image.
- No price, portfolio, token-list, phishing, simulation, analytics, telemetry, or hosted wallet API calls. The only runtime network egress is to user-configured RPC URLs.

## Architecture

```text
dapp page
  ↕ window.postMessage
MAIN-world EIP-1193 provider
  ↕ isolated content relay
MV3 service worker ── configured RPC (all reads + broadcasts)
  ↕ chrome.runtime messaging
offscreen keyring (decrypt + sign only)

popup / approval windows ── service worker
```

The service worker rehydrates networks, tokens, permissions, and the encrypted vault from `chrome.storage.local`. It never receives a plaintext seed or private key. Approval continuations are deliberately MVP-grade and remain live while the service worker handles the open approval window; durable restart recovery is a follow-up hardening item.

## Develop and load unpacked

Requirements: Node.js 22+, npm, and Chrome 109+.

```sh
npm install
npm run check
```

Then open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select this repository's `dist/` directory. `npm run dev` watches and rebuilds; reload the extension from `chrome://extensions` after a rebuild.

The default network is Anvil at `http://127.0.0.1:8545`, chain ID `31337`.

## End-to-end Anvil smoke test

Start Anvil. In the extension, either create a new wallet (which generates a BIP-39 Secret Recovery Phrase) or restore an existing HD wallet by Secret Recovery Phrase - every wallet starts from a seed.
Anvil's own mnemonic (`test test test test test test test test test test test junk`) restores its whole deterministic account set at once, and single Anvil keys can be imported afterwards as standalone accounts.
Those Anvil keys are public and deterministic - anyone can derive them, so keep them to the chain you are testing on.

```sh
anvil
```

Set a passphrase to encrypt the vault, then confirm the active account's native balance. On any local test page, collect the EIP-6963 provider and request access:

```js
let uss;
window.addEventListener('eip6963:announceProvider', ({ detail }) => {
  if (detail.info.rdns === 'inc.callister.unitedstarship') uss = detail.provider;
});
window.dispatchEvent(new Event('eip6963:requestProvider'));

await uss.request({ method: 'eth_requestAccounts' });
await uss.request({ method: 'eth_getBalance', params: [(await uss.request({ method: 'eth_accounts' }))[0], 'latest'] });
await uss.request({
  method: 'eth_sendTransaction',
  params: [{
    from: (await uss.request({ method: 'eth_accounts' }))[0],
    to: '0x000000000000000000000000000000000000dEaD',
    value: '0x1',
  }],
});
```

Fork chain 1 by adding a network whose chain ID is `1` and RPC URL is the fork endpoint. The balance shown by United Starship will still be the result of `eth_getBalance` from that endpoint. Add a forked ERC-20 from the Tokens tab; metadata probing and `balanceOf` also use that same endpoint.

The dapp integration surface is standard and intentionally frictionless after one approval:

```js
await uss.request({
  method: 'wallet_addEthereumChain',
  params: [{
    chainId: '0x1',
    chainName: 'My mainnet fork',
    rpcUrls: ['http://127.0.0.1:8545'],
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  }],
});
await uss.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
await uss.request({
  method: 'wallet_watchAsset',
  params: [{ type: 'ERC20', options: { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', decimals: 6 } }],
});
```

## Integrate with United Starship (for dapp developers)

**There is nothing to install.**
United Starship announces itself over [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963), which is a runtime browser protocol - the wallet is discovered by the page, not imported by the build.
No one installs a MetaMask package to use MetaMask through wagmi, and the same applies here.
Publishing a connector package would duplicate what wagmi and viem already do, so this section is documentation rather than an SDK.

### If you already use wagmi, viem, RainbowKit or Reown/Web3Modal: no code at all

Those libraries discover injected wallets through EIP-6963 (wagmi v2 does it by default via `multiInjectedProviderDiscovery`, and RainbowKit and Reown build on wagmi).
United Starship simply appears in the wallet picker alongside the others.
There is no United Starship connector to add and no special case to write.

### Discovering the provider yourself

```js
let uss = null;
window.addEventListener('eip6963:announceProvider', (event) => {
  if (event.detail.info.rdns === 'inc.callister.unitedstarship') uss = event.detail.provider;
});
window.dispatchEvent(new Event('eip6963:requestProvider'));
```

The announced `info` is exactly:

| field  | value |
| ------ | ----- |
| `rdns` | `inc.callister.unitedstarship` |
| `name` | `United Starship` |
| `uuid` | a fresh UUIDv4 per page session (per EIP-6963 - `rdns` is the stable identity, not this) |
| `icon` | a base64 `data:image/svg+xml` mark, 96x96, no remote fetch |

The wallet announces once at `document_start` and again on every `eip6963:requestProvider`, so dispatching the request event is enough however late your code runs.

![United Starship in an EIP-6963 wallet picker, next to another wallet](docs/eip6963-picker.png)

Match on **`rdns`**, never on `uuid`: per the spec the UUID identifies a provider *session* and is regenerated on each page load, while `inc.callister.unitedstarship` is the stable identity. The icon is base64-encoded rather than raw SVG markup, so it survives consumers and CSP paths that mangle unencoded `<`, `>` and quotes in a data URI.

### The two window handles

- **`window.ussEthereum` is always defined**, on every page, and is defined with `writable: false` and `configurable: false`. It is the reliable United Starship-specific handle: nothing else can overwrite it, and it does not depend on who else is installed. If you want *this* wallet specifically, use this.
- **`window.ethereum` is claimed only when nothing else has taken it**, or when the user explicitly opts in with `localStorage['uss:legacy-provider'] = 'true'` (applied on the next page load).

That second rule is why United Starship coexists with MetaMask instead of fighting it: with MetaMask installed, `window.ethereum` stays MetaMask's, United Starship stays reachable at `window.ussEthereum`, and both announce over EIP-6963 so the user picks. The wallet never overwrites another provider's handle behind the user's back.

### EIP-1193 usage

The provider implements `request`, `on` and `removeListener`. Errors reject with an `Error` carrying a numeric `code` (`4001` user rejected, `4100` unauthorized or locked, `4900` wallet unreachable, `4902` unknown chain).

```js
// Connect. Opens a review screen; rejects with code 4001 if the user declines.
const [account] = await uss.request({ method: 'eth_requestAccounts' });

// Reads. eth_accounts returns [] until the site is connected.
await uss.request({ method: 'eth_accounts' });
await uss.request({ method: 'eth_chainId' });     // '0x…'
await uss.request({ method: 'net_version' });     // decimal string

// Transactions and signatures. Each opens its own review screen.
await uss.request({ method: 'eth_sendTransaction', params: [{ from: account, to: '0x…', value: '0x1' }] });
await uss.request({ method: 'personal_sign', params: ['0x…hex message', account] });
await uss.request({ method: 'eth_signTypedData_v4', params: [account, JSON.stringify(typedData)] });

// Permissions and wallet management.
await uss.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
await uss.request({ method: 'wallet_getPermissions' });
await uss.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] });
await uss.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x1', chainName: 'My fork', rpcUrls: ['http://127.0.0.1:8545'] }] });
await uss.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
await uss.request({ method: 'wallet_watchAsset', params: [{ type: 'ERC20', options: { address: '0x…', symbol: 'USDC', decimals: 6 } }] });
```

Events:

```js
uss.on('chainChanged', (chainId) => { /* '0x…'; the user switched network */ });
uss.on('accountsChanged', (accounts) => { /* [] means locked or disconnected */ });
uss.on('connect', ({ chainId }) => { /* emitted when the user approves a connection */ });
```

Accurate detail worth knowing, because it is easy to get wrong:

- **`accountsChanged` with `[]` is the disconnect signal.** The wallet does not emit a separate `disconnect` event, so treat an empty array as the end of the session.
- **`provider.selectedAddress` and `provider.chainId` start as `null`** and are only populated when the corresponding event arrives. For initial state, call `eth_accounts` and `eth_chainId` - do not read the properties on load.
- **Events only reach connected sites.** Until the user approves your origin, no events are delivered to it.
- **`wallet_watchAsset` supports `type: 'ERC20'` only**; anything else is rejected with `-32602`.
- **Only `eth_signTypedData_v4`** is handled as a signing request. `eth_sign` and the v1/v3 typed-data variants are not implemented - they fall through to the node as raw RPC, so you get the node's error, not a wallet prompt.
- **No legacy shims.** There is no `enable()`, `send()` or `sendAsync()` - `request` only, per EIP-1193.
- A request that gets no answer within 120 seconds rejects with code `4900`.
- Connecting grants your origin the *active* account, and it follows the user: if they switch accounts, you get an `accountsChanged` for the new one.

### The differentiator: the RPC is the user's

Any method the wallet does not handle itself is **forwarded verbatim to whichever endpoint the user configured for the active network** - it is not rewritten, substituted with hosted data, or answered from a service.

That is the whole point, and it is what makes the same dapp code work against a local chain or a fork:

```js
// Cheat and dev methods reach the node untouched.
await uss.request({ method: 'anvil_setBalance', params: [account, '0x21e19e0c9bab2400000'] });
await uss.request({ method: 'anvil_impersonateAccount', params: ['0x…whale'] });
await uss.request({ method: 'evm_increaseTime', params: [86400] });
await uss.request({ method: 'evm_mine' });
```

`hardhat_*` and `tenderly_*` reach the node the same way. Plain reads (`eth_getBalance`, `eth_call`, `eth_getLogs`, …) are forwarded too, and do not require the user to connect first - only transactions, signatures and the wallet-management methods need an approved connection (`eth_requestAccounts` is how you get one).

Two consequences to design for:

- **`eth_chainId` tells you what the endpoint claims, not which chain it is.** A fork happily reports `0x1` while being a completely different chain from mainnet. If your dapp caches anything per chain, chain ID alone is not a safe key.
- **There is no allowlist and no hosted fallback.** If the user points the network at a local node, mainnet addresses in your app resolve against *that* node. That is intended: it is how a dapp gets tested against a fork without a separate build.

## Sending

Send is a first-class wallet action, not a dapp round trip: the balance card and every watched
token carry a **Send**, and every item on the NFTs tab can be transferred with
`safeTransferFrom`.

- **Amounts never touch a float.** The decimal string you type is scaled by the asset's own
  decimals into base units. An amount with more decimal places than the asset can hold is
  *refused*, because viem's `parseUnits` would otherwise round it - silently changing the
  number you typed is worse than declining it.
- **Max comes from the quote.** The wallet prices the exact call first, then offers
  `balance - fee ceiling` computed from the same gas and fee numbers the transaction will be
  built with. A Max recomputed from the displayed balance disagrees with the built
  transaction and fails on "insufficient funds for gas * price + value".
- **Recipients are checked for shape and EIP-55 checksum only.** There is no address book, no
  name resolution and no scam list. A mistyped checksummed address is rejected (viem's
  `getAddress` silently re-checksums one, so the check is explicit); the zero address and a
  send to yourself warn rather than block.
- **A review card before signing** shows the network, chain ID and RPC URL, the gas and fee
  ceiling, and the literal call - `to`, `value`, and the calldata prefix - so what you approve
  is what gets signed.
- **Honest outcomes.** The transaction hash is persisted *before* the receipt wait begins, so
  a service-worker eviction mid-wait cannot turn a broadcast transaction into a silent hang;
  the popup shows pending → confirmed (or a revert, said plainly), then re-reads the balance
  from chain.

## NFTs: discovery that works on a chain nobody indexes

The **NFTs** tab finds ERC-721 and ERC-1155 holdings the same way the Approvals tab finds
allowances, and for the same reason: no hosted NFT API covers your `anvil` instance or your
private fork.

- **Discovery** is a chunked, cancellable `eth_getLogs` sweep of your configured RPC for
  transfers *into* the active account, then a live `ownerOf` / `balanceOf` so only what you
  still hold is listed. ERC-20 and ERC-721 `Transfer` share one topic0 and are separated by
  their topic count; ERC-1155 indexes `(operator, from, to)`, so the recipient is `topic3`.
- **Add by contract address** is the reliable manual path - ownership is confirmed on chain
  before anything is added, and manually added items survive a rescan. It needs no historical
  log access at all, which is why it is the recommended path on a live L1.
- **Where log-scan discovery does and does not work, stated in the UI.** On a fork or a local
  chain the whole history is short and a sweep sees all of it. On a long-lived L1 a bounded
  window covers hours of a chain that is years old, and many public endpoints refuse
  historical `eth_getLogs` outright (`publicnode` answers a 5,000-block query with HTTP 403 and
  "Archive requests require a personal token"). The wallet says which of those happened, keeps
  the endpoint's own words, and points at the two things that actually help: add and select an
  RPC that allows deep log queries, or add the collection by address. **A failed scan is never
  reported as an empty result** - it establishes nothing, so it never claims "no NFTs found".
- **Artwork is rendered only when it is stored on chain.** A `tokenURI` that resolves to a
  `data:` image is decoded locally and shown. An image hosted off chain (HTTP, IPFS, Arweave)
  is **never fetched and never rewritten to a public gateway**: doing so would hand your
  address and IP to a third-party host and would need a weaker extension CSP than this wallet
  ships (`img-src 'self' data:`). Those items show their collection, token ID, metadata name
  and a copyable URI behind a generated tile - no broken images, and no silently missing art.
- Decoded on-chain art is never written to storage (the extension has no `unlimitedStorage`,
  and a few on-chain SVGs would exhaust the quota); it is re-read on demand and cached only in
  popup memory.

## Token approvals: a developer inspector for local chains and forks

The **Approvals** tab (next to Tokens, NFTs and Sites) lists every token approval the active account has granted on the active network, and revokes them.

It is deliberately built the way a fork demands.
Public approval dashboards work by querying hosted indexers, and no indexer exists for your `anvil` instance or your private mainnet fork - so discovery here is a **chunked `eth_getLogs` sweep of the RPC you configured**, and nothing else.
There is no third-party API, no hosted indexer, and no remote asset in the path; the only egress remains JSON-RPC to your own endpoint.

- **Discovery.** One log filter per block range, matched on your account in `topic1`, covering ERC-20 `Approval`, ERC-721/ERC-1155 `ApprovalForAll`, single-item ERC-721 `Approval`, and Permit2's `Approval`/`Permit`. ERC-20 and ERC-721 `Approval` share one topic0 and are separated by their topic count.
- **Live truth, not log history.** Every candidate found in the logs is then re-read on chain - `allowance`, `isApprovedForAll`, `getApproved` + `ownerOf`, Permit2 `allowance` - so the number shown is the current one, and an approval that has since been revoked (or expired, or whose NFT you no longer hold) never appears.
- **Fork-friendly scanning.** The default range starts at the node's fork point when it reports one (`anvil_nodeInfo` / `hardhat_metadata`); otherwise it is a bounded lookback, and the range is selectable up to the whole chain. Ranges are chunked (20,000 blocks by default) and the chunk shrinks automatically when an RPC refuses a range or result count. The sweep runs in the service worker with visible progress and a cancel, so closing the popup does not kill it.
- **Risk flags, stated as facts.** `UNLIMITED` for `2^256-1`-class values (and Permit2's `2^160-1`), `≥ supply` when an allowance is at or above the token's current `totalSupply`, `no code` when the spender is not a contract on this chain, and the blanket scope of an `ApprovalForAll`. Riskiest first.
- **Spender labels are never guessed.** A spender is labelled only if it is one of a handful of canonical, checksum-verified addresses (Permit2, Uniswap V2 Router 02, Uniswap V3 SwapRouter, 0x Exchange Proxy) or a bundled catalog token; anything else shows its raw address.
- **Revocation.** `approve(spender, 0)`, `setApprovalForAll(operator, false)`, `approve(0x0, tokenId)`, or `Permit2.approve(token, spender, 0, 0)` - signed by the active account through the same keyring and sent to the same RPC as any other transaction. The exact call and selector are shown before signing. Batch-select revokes sequentially, one transaction per approval (there is no batching contract). ERC-20 and Permit2 allowances can also be set to an exact amount instead of zero. Each row is re-read from chain once its transaction mines.

**This is a developer inspector, not a security product.**
It consults no exploit, phishing, or scam database, it does not score or simulate anything, and it makes no judgement about whether a spender is safe.
It shows you what your RPC says you have approved, and it offers no guarantees.

Verify the loop against a chain you control:

```sh
# grant, from the same key the wallet holds
cast send $TOKEN "approve(address,uint256)" $SPENDER $(cast max-uint) --rpc-url $RPC --private-key $KEY
cast send $NFT   "setApprovalForAll(address,bool)" $OPERATOR true    --rpc-url $RPC --private-key $KEY

# then Approvals -> Scan in the popup, revoke the rows, and confirm on chain
cast call $TOKEN "allowance(address,address)(uint256)" $OWNER $SPENDER --rpc-url $RPC   # 0
cast call $NFT "isApprovedForAll(address,address)(bool)" $OWNER $OPERATOR --rpc-url $RPC # false
```

### Manual release acceptance checklist

Automated Chrome runners do not reliably load unpacked MV3 extensions, so this browser acceptance check is intentionally manual:

1. Run `npm ci && npm run check && npm run package`.
2. Start a chain-1 fork: `anvil --fork-url "$YOUR_ARCHIVE_RPC" --chain-id 1`. Keep it bound to localhost.
3. Open `chrome://extensions`, enable Developer mode, click **Load unpacked**, and select the generated `dist/` directory. Confirm Chrome reports no manifest or service-worker errors.
4. Open United Starship and set up an account with a fresh passphrase: create a new wallet (generating a Secret Recovery Phrase) or restore one by Secret Recovery Phrase; Anvil account zero (`0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80`) can then be imported by private key as an additional account. Confirm the permanent **verify the RPC URL and chain ID** caution bar remains visible on every popup screen.
5. Add `http://127.0.0.1:8545` as a network with chain ID `1`, then select it. Confirm the displayed address balance matches `cast balance <address> --rpc-url http://127.0.0.1:8545`.
6. Change that balance through the fork (`cast rpc anvil_setBalance <address> 0x21e19e0c9bab2400000 --rpc-url http://127.0.0.1:8545`), refresh the popup, and confirm the new value appears. This proves chain-1 balance reads use the configured fork rather than a hosted API.
7. From Tokens, add a contract that exists in the fork - mainnet USDC (`0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`) is convenient. Confirm it is accepted on the chain-1 fork and `balanceOf` matches a direct `cast call` against the same RPC. For plain non-forked Anvil, deploy any ERC-20 and add its address instead.
8. Serve `tests/fixtures/dapp.html` from localhost, connect through the discovered `inc.callister.unitedstarship` EIP-6963 provider, and approve the site. Confirm `window.ethereum` was not replaced if another wallet was already present.
9. Submit the example `eth_sendTransaction`, approve the extension window, and confirm the returned hash/receipt on Anvil. Repeat once with explicit `gasPrice` to cover legacy signing; the default path covers EIP-1559.
10. Exercise `personal_sign`, `eth_signTypedData_v4`, `wallet_addEthereumChain`, `wallet_switchEthereumChain`, and `wallet_watchAsset`; approve each request and verify the result in the popup/dapp. Confirm each approval screen names the chain ID and RPC URL it is about to use.
11. From **Approvals**, scan the fork (start with **Whole chain** on a short local chain, or the fork-point default on a fork). Grant an unlimited ERC-20 approval and an NFT `setApprovalForAll` beforehand, confirm both appear with the `UNLIMITED` / `All items` flags, revoke them, and confirm `cast call` reports `allowance() == 0` and `isApprovedForAll() == false` against the same RPC.
12. **Send** the native coin to a second account and confirm both balances move by the expected amounts (`cast balance`), then send an ERC-20 - use a **6-decimal** token, since 18 decimals hides a scaling mistake - and confirm `balanceOf` moved by the exact base-unit figure. Check that an amount with more decimal places than the token holds is refused, and that an amount larger than the balance is refused with the most-you-can-send figure rather than reaching the review card.
13. From **NFTs**, mint an ERC-721 and an ERC-1155 to the account, scan, and confirm both appear with live balances and that an item you transfer away disappears on rescan. Transfer one item from the tab and confirm `ownerOf` changed. Confirm a collection whose art is off chain shows its metadata and URI rather than a broken image, and that no `http(s)` image request appears in the network log.
14. Drive the approval screens from the smoke dapp: confirm a decodable ERC-20 `transfer` shows a method name, named parameters and the amount in token units; an unknown selector is labelled undecoded with its raw calldata; a `personal_sign` of readable text renders as text and of binary bytes renders as hex; and `eth_signTypedData_v4` shows the domain and message fields.

Record the Chrome version, fork command (with secrets removed), transaction hashes, and screenshots for the release review.

## Production package

```sh
npm run package
```

This creates `artifacts/united-starship-0.1.0.zip` containing only the bundled MV3 extension. Production output contains no remote scripts, `eval`, source-map fetches, or CDN assets.

### Store submission assets

The full Chrome Web Store submission kit is prepared in [`store/`](store/) and [`docs/`](docs/); the maintainer's remaining step is a guided dashboard flow (see the submission runbook noted below):

- **Listing copy** - [`store/LISTING.md`](store/LISTING.md): name, <=132-char summary, Developer Tools category, full description (with the "why United Starship vs MetaMask" narrative above), single-purpose statement, and paste-ready justifications for every permission and host permission.
- **Privacy policy** - [`store/PRIVACY.md`](store/PRIVACY.md) plus the hostable [`docs/privacy.html`](docs/privacy.html) (served via GitHub Pages at `https://callister-inc.github.io/united-starship/privacy.html`).
- **Data-safety answers** - [`store/DATA-SAFETY.md`](store/DATA-SAFETY.md) for the dashboard's data-use form.
- **Brand + icons** - [`store/BRAND.md`](store/BRAND.md) (rationale), the manifest icon set `public/icons/icon-{16,32,48,128}.png`, the 128 store icon and promo/marquee tiles in [`store/assets/`](store/assets/). All are generated from `public/icon.svg` via `npm run brand`.
- **Store screenshots** - [`store/screenshots/`](store/screenshots/): 1280x800 shots of the create-wallet backup step, the multi-account switcher, the network switcher with logos, the token list with logos, the live RPC balance, the onboarding hero, and the approvals inspector (list and revoke).

### Captain decision required: listed vs unlisted

The authoritative product plan warns that a wallet which signs on live chains without consumer guardrails may draw store-review scrutiny; that is a function of the capability, not the name, and it has not changed. What the listing must not do is overclaim: the copy describes what the wallet does and states plainly what it does not check. **Do not choose the listing visibility implicitly.** The reliable MVP distribution path is an **unlisted Chrome Web Store listing**; the captain must decide listed vs unlisted before submission. Load-unpacked remains the primary development path.

## Security posture and MVP limits

- Show, do not decide: United Starship does not judge whether an endpoint, chain ID, token, RPC method, or transaction is safe. It shows you what it is about to do - including the chain ID and RPC URL on every approval - and then does it.
- Full BIP-39 HD wallet: multiple accounts, seed-phrase and private-key import, and reveal seed / show private key behind the passphrase, all restorable from your own Secret Recovery Phrase; the remaining limits are no developer-run cloud recovery service, no hardware wallet, no cloud sync, no simulation, no phishing detection, and no production-vault claims.
- Unlock state is intentionally lost with the offscreen document/browser session.
- The broad host permission is necessary because the user may configure any RPC hostname. No other destination is compiled into runtime code.
- Popup values and approval payloads are escaped before rendering.
- A service-worker restart can expire an in-flight approval. The dapp receives an error or times out and should retry; durable approval recovery belongs to the hardening phase.

## Brand, onboarding, and the 3D mascot

- The visual identity is **the courier**: an original faceted exploration starship - a flat broad delta hull, upswept wingtips, twin canted fins - on a cool graphite/steel palette with a single hazard-amber accent, deliberately distinct from MetaMask and modelled on no existing franchise ship. See [`store/BRAND.md`](store/BRAND.md); all marks are generated from one source (`scripts/make-logo.mjs`, `npm run brand`).
- First install opens an **onboarding hero page** (`onboarding.html`) with the permanent caution bar, the value proposition, and the create-or-import wallet setup flow.
- That hero shows an animated **3D mascot** built with three.js - the same ship, which turns a full 360 degrees to keep its nose on your cursor, banks into the turn, and drifts when you leave it alone, with sparse star streaks flying past along whatever heading it is pointing (dropped under `prefers-reduced-motion`). It is lazy-loaded and code-split (`dist/mascot.js`) so it never touches the popup or service-worker path, and it degrades to the static logo when WebGL is unavailable. Build details and how to swap the model are in [`docs/3d-mascot.md`](docs/3d-mascot.md).

## Scripts

- `npm run dev` - watch build into `dist/`
- `npm run typecheck` - strict TypeScript check
- `npm test` - unit tests, including arbitrary-method proxy forwarding, the approvals scanner against an in-memory fake chain, and the offscreen storage-isolation guard
- `npm run check` - typecheck, tests, and production build
- `npm run package` - production build and Web Store zip
- `npm run brand` - regenerate the logo/icon/promo SVGs from `scripts/make-logo.mjs`

MIT licensed. See [LICENSE](LICENSE).
