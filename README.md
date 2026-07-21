# UnSafe Wallet

> **UnSafe is for test keys only. Never fund an account imported into this wallet.**

UnSafe Wallet is blAIcos's guardrail-free Ethereum developer wallet. It is a from-scratch Manifest V3 Chrome extension for local chains and mainnet forks: it trusts the configured JSON-RPC endpoint, signs with an explicitly imported test key, and does not substitute hosted data or apply mainnet address/network blocklists.

This is an MVP, not a consumer wallet or a MetaMask replacement.

## What this cut proves

- EIP-1193 `request`, event listeners, standard error codes, and opt-in legacy `window.ethereum` injection.
- EIP-6963 discovery as `io.blaicos.unsafe` / “UnSafe Wallet” with `isMetaMask: false` and `isUnsafeWallet: true`.
- Coexistence with other wallets: `window.ethereum` is only set when absent. The provider is always available as `window.unsafeEthereum`; setting `localStorage['unsafe-wallet:legacy-provider']='true'` opts into taking the legacy slot on the next page load.
- `eth_getBalance` and ERC-20 `balanceOf` always go to the active configured RPC, including when `chainId` is `0x1`.
- Any HTTP(S) RPC, chain ID, duplicate chain ID, and ERC-20 address can be added. There is no known-token or known-network list.
- Unknown RPC methods are passed through verbatim, including `anvil_*`, `hardhat_*`, `tenderly_*`, and `evm_*` methods.
- AES-GCM encrypted raw-private-key import behind PBKDF2/passphrase; the decrypted test key exists only in offscreen-document memory and never in the service worker.
- EIP-1559 and legacy transaction signing with overridable fields, RPC-fetched nonce/gas/fees, `personal_sign`, and `eth_signTypedData_v4`.
- Explicit dapp approvals for connection, networks, tokens, transactions, and messages; connected-site revocation in the popup.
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

The service worker rehydrates networks, tokens, permissions, and the encrypted vault from `chrome.storage.local`. It never receives a plaintext private key. Approval continuations are deliberately MVP-grade and remain live while the service worker handles the open approval window; durable restart recovery is a follow-up hardening item.

## Develop and load unpacked

Requirements: Node.js 22+, npm, and Chrome 109+.

```sh
npm install
npm run check
```

Then open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select this repository's `dist/` directory. `npm run dev` watches and rebuilds; reload the extension from `chrome://extensions` after a rebuild.

The default network is Anvil at `http://127.0.0.1:8545`, chain ID `31337`.

## End-to-end Anvil smoke test

Start Anvil and import one of the deterministic private keys printed by Anvil. These are public test keys; never reuse one elsewhere.

```sh
anvil
```

Open the extension, import the key with a local passphrase, and confirm its native balance. On any local test page, collect the EIP-6963 provider and request access:

```js
let unsafe;
window.addEventListener('eip6963:announceProvider', ({ detail }) => {
  if (detail.info.rdns === 'io.blaicos.unsafe') unsafe = detail.provider;
});
window.dispatchEvent(new Event('eip6963:requestProvider'));

await unsafe.request({ method: 'eth_requestAccounts' });
await unsafe.request({ method: 'eth_getBalance', params: [(await unsafe.request({ method: 'eth_accounts' }))[0], 'latest'] });
await unsafe.request({
  method: 'eth_sendTransaction',
  params: [{
    from: (await unsafe.request({ method: 'eth_accounts' }))[0],
    to: '0x000000000000000000000000000000000000dEaD',
    value: '0x1',
  }],
});
```

Fork chain 1 by adding a network whose chain ID is `1` and RPC URL is the fork endpoint. The balance shown by UnSafe will still be the result of `eth_getBalance` from that endpoint. Add a forked ERC-20 from the Tokens tab; metadata probing and `balanceOf` also use that same endpoint.

The blAIcos integration surface is standard and intentionally frictionless after one approval:

```js
await unsafe.request({
  method: 'wallet_addEthereumChain',
  params: [{
    chainId: '0x1',
    chainName: 'My mainnet fork',
    rpcUrls: ['http://127.0.0.1:8545'],
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  }],
});
await unsafe.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
await unsafe.request({
  method: 'wallet_watchAsset',
  params: [{ type: 'ERC20', options: { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', decimals: 6 } }],
});
```

### Manual release acceptance checklist

Automated Chrome runners do not reliably load unpacked MV3 extensions, so this browser acceptance check is intentionally manual:

1. Run `npm ci && npm run check && npm run package`.
2. Start a chain-1 fork: `anvil --fork-url "$YOUR_ARCHIVE_RPC" --chain-id 1`. Keep it bound to localhost.
3. Open `chrome://extensions`, enable Developer mode, click **Load unpacked**, and select the generated `dist/` directory. Confirm Chrome reports no manifest or service-worker errors.
4. Open UnSafe Wallet and import Anvil account zero (`0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80`) with a disposable passphrase. Confirm the permanent red **test keys only / never fund this** banner remains visible on every popup screen.
5. Add `http://127.0.0.1:8545` as a network with chain ID `1`, then select it. Confirm the displayed address balance matches `cast balance <address> --rpc-url http://127.0.0.1:8545`.
6. Change that balance through the fork (`cast rpc anvil_setBalance <address> 0x21e19e0c9bab2400000 --rpc-url http://127.0.0.1:8545`), refresh the popup, and confirm the new value appears. This proves chain-1 balance reads use the configured fork rather than a hosted API.
7. From Tokens, add a contract that exists in the fork—mainnet USDC (`0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`) is convenient. Confirm it is accepted on the chain-1 fork and `balanceOf` matches a direct `cast call` against the same RPC. For plain non-forked Anvil, deploy any ERC-20 and add its address instead.
8. Serve `tests/fixtures/dapp.html` from localhost, connect through the discovered `io.blaicos.unsafe` EIP-6963 provider, and approve the site. Confirm `window.ethereum` was not replaced if another wallet was already present.
9. Submit the example `eth_sendTransaction`, approve the extension window, and confirm the returned hash/receipt on Anvil. Repeat once with explicit `gasPrice` to cover legacy signing; the default path covers EIP-1559.
10. Exercise `personal_sign`, `eth_signTypedData_v4`, `wallet_addEthereumChain`, `wallet_switchEthereumChain`, and `wallet_watchAsset`; approve each request and verify the result in the popup/dapp.

Record the Chrome version, fork command (with secrets removed), transaction hashes, and screenshots for the release review.

## Production package

```sh
npm run package
```

This creates `artifacts/unsafe-wallet-0.1.0.zip` containing only the bundled MV3 extension. Production output contains no remote scripts, `eval`, source-map fetches, or CDN assets.

Before submission, prepare and review:

- 128×128 store icon (the extension icon is included, but should receive a final brand pass).
- At least one store screenshot and any desired promotional tile in the dimensions currently required by the Chrome Web Store dashboard.
- Short and detailed single-purpose descriptions centered on mainnet-fork development.
- A privacy disclosure/policy explaining local encrypted key storage, configured-RPC egress, broad host permission, and zero analytics.
- Permission justifications for `storage`, `offscreen`, `<all_urls>`, and content-script page access.
- Support/contact URL and final version/release notes.

### Captain decision required: listed vs unlisted

The authoritative product plan warns that a public wallet branded “UnSafe” and able to sign chain-1 transactions may draw review scrutiny despite the persistent test-key warning. **Do not choose the listing visibility implicitly.** The reliable MVP distribution path is an **unlisted Chrome Web Store listing**; the captain must decide listed vs unlisted before submission. Load-unpacked remains the primary development path.

## Security posture and MVP limits

- Warn, do not block: UnSafe does not decide whether an endpoint, chain ID, token, RPC method, or transaction is safe.
- One raw test key only; no mnemonic, hardware wallet, cloud sync, account recovery, simulation, phishing detection, or production-vault claims.
- Unlock state is intentionally lost with the offscreen document/browser session.
- The broad host permission is necessary because the user may configure any RPC hostname. No other destination is compiled into runtime code.
- Popup values and approval payloads are escaped before rendering.
- A service-worker restart can expire an in-flight approval. The dapp receives an error or times out and should retry; durable approval recovery belongs to the hardening phase.

## Scripts

- `npm run dev` — watch build into `dist/`
- `npm run typecheck` — strict TypeScript check
- `npm test` — unit tests, including arbitrary-method proxy forwarding
- `npm run check` — typecheck, tests, and production build
- `npm run package` — production build and Web Store zip

MIT licensed. See [LICENSE](LICENSE).
