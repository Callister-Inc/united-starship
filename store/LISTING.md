# United Star Ship - Chrome Web Store Listing

This file is dashboard-ready copy.
Paste each section into the matching field in the Chrome Web Store developer dashboard.

## Extension name

United Star Ship

## Summary (short description)

Guardrail-free Ethereum dev wallet for local and forked EVM chains via your own RPC. Test keys only - never import real funds. (126 characters)

## Category

Developer Tools

## Full description

READ THIS FIRST: United Star Ship is a DEVELOPER / TEST wallet for local and forked chains. TEST KEYS ONLY - never import a private key, or fund an account, that holds real funds. It deliberately removes the consumer-safety guardrails a real wallet has, so the only key that is safe in it is a key that is worthless. Every screen carries a permanent hazard-amber warning saying exactly that.

United Star Ship is a guardrail-free Ethereum developer wallet for local and forked EVM chains, published by Callister Inc.
It is a from-scratch Manifest V3 Chrome extension built for testing against chains you run yourself: Anvil, Foundry/Forge, Hardhat, Tenderly, and other mainnet or testnet forks.
It trusts the JSON-RPC endpoint you configure, signs with keys you create or import - a BIP-39 HD wallet or standalone test keys - and never substitutes hosted data or applies mainnet address, network, or token blocklists.

This is a developer tool, not a consumer wallet, and not a MetaMask replacement.

### What it does

- Exposes a standard EIP-1193 provider and announces itself for EIP-6963 discovery as "United Star Ship" (rdns inc.callister.unitedstarship), with isMetaMask=false and isUnitedStarShip=true.
- Manages keys as a full BIP-39 HD wallet: create a new wallet with a 12- or 24-word Secret Recovery Phrase, add multiple accounts, import an existing HD wallet by Secret Recovery Phrase or a standalone account by private key, and reveal the Secret Recovery Phrase or show an account's private key behind your passphrase.
- Forwards RPC methods verbatim to your configured endpoint, including developer and cheat methods such as anvil_*, hardhat_*, tenderly_*, and evm_*.
- Ships a bundled catalog of common EVM networks and ERC-20 tokens (with locally bundled logos, no remote asset fetch), and lets you add any HTTP or HTTPS RPC, any chain ID (duplicates allowed, no reserved mainnet), and any ERC-20 token address. There is no known-network, known-token, phishing, or address blocklist.
- Reads native balances (eth_getBalance) and ERC-20 balances (balanceOf) only from your active configured RPC, even when the chain ID is 0x1. There is no hosted balance or price API.
- Signs transactions (EIP-1559 and legacy) and messages (personal_sign, eth_signTypedData_v4) against whatever chain you have selected.
- Requires an explicit in-extension approval for every connection, network change, token add, transaction, and message, and lets you revoke connected sites from the popup.
- Inspects and revokes token approvals from an Approvals tab: it finds every ERC-20 allowance, ERC-721/ERC-1155 setApprovalForAll operator, single-item ERC-721 approval, and Permit2 allowance the active account has granted, flags unlimited ones, and revokes them individually or in a batch (or sets an ERC-20/Permit2 allowance to an exact amount). Discovery is a chunked eth_getLogs sweep of your own configured RPC - not a hosted indexer - so it works on a local chain or a private fork, and every allowance shown is re-read from chain. This is a developer inspector, not a security product: it consults no exploit, phishing, or scam database and makes no judgement about whether a spender is safe.

### Why United Star Ship (and why it's distinct from MetaMask)

MetaMask is a consumer wallet.
Its job is to protect ordinary users holding real funds, so it is built around consumer-safety rails: it warns on or restricts unusual custom networks, it does not exist to pass arbitrary anvil_* or tenderly_* cheat RPCs straight through to your node, it layers on phishing, allowance, and scam guardrails, and it is not designed for rapidly adding and discarding throwaway networks and tokens against a fork.
Those rails are exactly right for a consumer wallet, and exactly the friction a protocol developer hits when testing against a local or forked chain.

United Star Ship is a full-featured wallet in its own right: a BIP-39 HD wallet with multiple accounts, import by Secret Recovery Phrase or by private key, a network switcher over a bundled catalog of common EVM networks, and a bundled token catalog.
What sets it apart from MetaMask is not a shorter feature list but the deliberate removal of consumer-safety rails, for testing only.
It passes your configured RPC through verbatim (including cheat and dev methods), it lets you add any network and any token without a blocklist, and it will sign against any chain you select.
The trade-off is stated plainly and permanently: a prominent hazard-amber warning banner reading "DEV WALLET - TEST KEYS ONLY. For local and forked chains: never import a key or fund an account that holds real funds." is shown on every popup, approval, and onboarding screen, because removing the guardrails is only safe when the key is worthless.
The name is a hammer, not a warning, so the warning is carried by the product on every screen instead of by the name.

Be clear about the danger, because the name is not: because it removes those protections, United Star Ship must never hold a real private key or real funds.
It is not a consumer wallet.
By default it only claims window.ethereum when no other provider is present, so it coexists with MetaMask through EIP-6963 rather than replacing it (the provider is always reachable as window.ussEthereum, and an opt-in localStorage flag can claim the legacy window.ethereum slot if you want it to).

### What it deliberately does NOT do

- No analytics, no telemetry, no tracking.
- No price, portfolio, token-list, phishing, scam-scoring, or simulation service.
- No approval risk scoring, exploit database, or hosted approval indexer. The approvals inspector only reports what your own RPC returns.
- No hosted wallet API and no external detection service. Approval screens state this literally: "United Star Ship warns but does not simulate, block, score, or send this request to any external detection service."
- No hardware wallet, no cloud sync, and no developer-run cloud recovery service (your own Secret Recovery Phrase restores the wallet).

### Keys and storage

You either create a new BIP-39 HD wallet (a 12- or 24-word Secret Recovery Phrase) or import one by Secret Recovery Phrase, and you can also import standalone accounts by private key.
The Secret Recovery Phrase and any imported private keys are held in one vault encrypted with AES-256-GCM, using a key derived by PBKDF2-SHA-256 with 310,000 iterations from a passphrase you choose (minimum 8 characters).
The encrypted vault is stored only in chrome.storage.local on your own device and is never transmitted.
The decrypted seed and private keys exist only in the ephemeral memory of an offscreen document, never in the service worker, and are lost when the browser session ends.
Public account metadata (account names and addresses, and which account is active), plus your networks, tokens, and per-site permissions, are stored as ordinary local data in the same chrome.storage.local; only the vault is encrypted, and none of it is transmitted.

### Network egress

The only runtime network egress is JSON-RPC POST requests to the RPC URL(s) you configure.
Nothing is sent to any developer-controlled server.
That includes the approvals inspector: approval discovery is eth_getLogs plus follow-up eth_call reads against your own endpoint, with no indexer or third-party API involved.

Published by Callister Inc. Open source (MIT): https://github.com/Callister-Inc/mjolnir

## Single-purpose statement

United Star Ship has a single purpose: it is a developer wallet for testing against local and forked EVM chains through user-configured JSON-RPC endpoints.
Everything it does serves that purpose: it exposes a standard EIP-1193 / EIP-6963 provider to dapps you connect, forwards RPC calls (including developer cheat methods) verbatim to the endpoint you configure, lets you add arbitrary test networks and tokens, inspects and revokes the token approvals the account has granted on that endpoint, and signs transactions and messages with the test keys you create or import.
It is not a consumer wallet and is intended to hold only disposable test keys.

## Permission justifications

Paste each block into the matching per-item field in the dashboard.

### storage

The extension persists its state locally with chrome.storage.local: the AES-256-GCM encrypted vault (the HD wallet's Secret Recovery Phrase and any imported private keys), plus the user's configured networks, added tokens, and per-site connection permissions.
This is required so the wallet retains the user's setup and encrypted vault between sessions on the same device.
None of this data is transmitted anywhere; it stays on the user's machine.

### offscreen

The extension hosts the decrypted seed and private keys and all signing operations in an offscreen document so the raw secrets never live in the service worker.
An offscreen document has no chrome.storage access, so the service worker owns the encrypted vault and passes it to the offscreen document by message only when the user unlocks; the decrypted seed and keys then exist only in the offscreen document's ephemeral memory and are discarded when the session ends.
The offscreen permission is required to create that isolated signing context.

### host permission: <all_urls>

The user may point the wallet at an RPC endpoint on any host - localhost, a developer tunnel, or a cloud-hosted fork - so RPC egress cannot be restricted to a fixed allowlist of domains.
In addition, the provider content scripts must be able to inject on any dapp origin the user chooses to visit so those dapps can discover and connect to the wallet.
The only runtime network egress the extension performs is JSON-RPC requests to the user's own configured RPC URL(s); it contacts no developer-controlled server.

### content-script page access (the <all_urls> content scripts)

The extension injects two content scripts at document_start on all sites: a MAIN-world script that exposes the EIP-1193 provider and announces it for EIP-6963 discovery, and an isolated-world relay that forwards requests to the background service worker.
They run on all sites because the developer may connect the wallet to a dapp served from any origin (localhost, a staging host, or a production URL under test).
The scripts only expose the provider and relay messages; they do not read or exfiltrate page content.

## Notes for reviewer

The single legitimate purpose is local and forked EVM chain development.
The extension's design intent is that every key it holds is a throwaway test key (for example, one of Anvil's deterministic accounts, or a Secret Recovery Phrase generated only for testing), which is why every popup, approval, and onboarding screen carries a permanent, prominent hazard-amber "DEV WALLET - TEST KEYS ONLY / never import a key or fund an account that holds real funds" warning.

Distribution note: the project's own README flags that a public wallet able to sign chain-1 transactions with the consumer guardrails removed may warrant an unlisted listing; the maintainers plan to decide listed vs unlisted before submission.

Code-verification notes and minor discrepancies found while writing this copy:

- Encryption scope: only the vault (the Secret Recovery Phrase and any imported private keys) is encrypted (AES-256-GCM). The user's public account metadata, networks, tokens, and site permissions are stored in chrome.storage.local as plaintext JSON. All of it is local and none of it is transmitted, but the copy is careful to say only the vault is encrypted, not "all local data."
- window.ethereum: the internally supplied fact said the provider claims window.ethereum "only when no other provider is present." The code additionally supports an opt-in override: if the user sets localStorage['uss:legacy-provider']='true', the provider will claim the legacy window.ethereum slot on the next page load even when another provider exists. The listing reflects the default (claim only when absent) and discloses the opt-in.
- On-screen banner: the warning banner in popup.html, approval.html, and onboarding.html reads "DEV WALLET - TEST KEYS ONLY. For local and forked chains: never import a key or fund an account that holds real funds." with plain hyphens, matching this copy. It is identical on all three surfaces and is never hidden or dismissible.
- The approval-screen sentence quoted in this listing ("United Star Ship warns but does not simulate, block, score, or send this request to any external detection service.") is reproduced verbatim from src/approval.ts.
