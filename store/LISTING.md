# United Starship - Chrome Web Store Listing

This file is dashboard-ready copy.
Paste each section into the matching field in the Chrome Web Store developer dashboard.

## Extension name

United Starship

## Summary (short description)

Powerful full-control EVM wallet: HD multi-account, any network or token, your own RPC passed through verbatim. (111 characters)

## Category

Developer Tools

## Full description

United Starship is a powerful EVM wallet that does exactly what you tell it. Published by Callister Inc.

It is a full BIP-39 HD wallet - multiple accounts, import by Secret Recovery Phrase or by private key - with full control over every network, RPC endpoint and token it touches, plus a token-approvals inspector that works on any chain you can reach. Point it at a local node, a fork, or a live chain: it connects to the JSON-RPC endpoint you configure and passes your calls through verbatim, cheat and dev methods included. It never substitutes hosted data and applies no address, network, or token blocklists.

The responsibility that comes with that control is stated on every screen rather than buried: verify the RPC URL and chain ID before you connect or sign. No network, phishing, or allowance checks stand between you and the chain, and every approval screen shows the chain ID and RPC URL the request will be sent to. This wallet does not claim to vet any of it for you.

### What it does

- Exposes a standard EIP-1193 provider and announces itself for EIP-6963 discovery as "United Starship" (rdns inc.callister.unitedstarship), with isMetaMask=false and isUnitedStarship=true. It claims window.ethereum only when no other wallet has, so it coexists with the wallets you already have.
- Manages keys as a full BIP-39 HD wallet: create a new wallet with a 12- or 24-word Secret Recovery Phrase, add multiple accounts, import an existing HD wallet by Secret Recovery Phrase or a standalone account by private key, and reveal the Secret Recovery Phrase or show an account's private key behind your passphrase.
- Forwards RPC methods verbatim to your configured endpoint, including developer and cheat methods such as anvil_*, hardhat_*, tenderly_*, and evm_*.
- Ships a bundled catalog of common EVM networks and ERC-20 tokens (with locally bundled logos, no remote asset fetch), and lets you add any HTTP or HTTPS RPC, any chain ID (duplicates allowed, no reserved mainnet), and any ERC-20 token address. There is no known-network, known-token, phishing, or address blocklist.
- Reads native balances (eth_getBalance) and ERC-20 balances (balanceOf) only from your active configured RPC, even when the chain ID is 0x1. There is no hosted balance or price API.
- Signs transactions (EIP-1559 and legacy) and messages (personal_sign, eth_signTypedData_v4) against whatever chain you have selected, with overridable gas, fee and nonce fields.
- Shows the active account as a scannable QR from a Receive action, carrying an EIP-681 payment URI (address plus chain) or a bare address for simpler scanners, with the network and the active endpoint shown beside it. The code is generated inside the extension, so no QR service is contacted and the receiving address is not sent anywhere. Where the endpoint is demonstrably not the public chain its chain id claims - a fork, or a local node - the screen says so and defaults to the address-only code, because a wallet scanning "@1" would otherwise be told Ethereum Mainnet.
- Locks itself after a period of inactivity - 13 minutes by default, configurable including an explicit "never" - and wipes the decrypted keys from memory when it does, so locking is real rather than cosmetic. Only using the wallet counts as activity; a dapp request does not keep it unlocked.
- Keeps an Activity tab of what the wallet sent from the active account on the active network, newest first, with status, amount, counterparty, block and a copyable transaction hash. It is the wallet's own record of what it signed - not full chain history, which would require an indexer this wallet does not use - and a transaction still in flight is flagged on the tab so it is never lost track of.
- Makes every network configurable, including the bundled ones. Each network holds a list of RPC endpoints and you choose which is live (endpoints are added and removed, not edited in place); name, chain ID, symbol and explorer are editable on catalog networks as much as custom ones, with a reset-to-default that restores what the wallet shipped. There is an explicit balance refresh that re-reads from the endpoint currently selected, and it runs automatically whenever you change one.
- Sends the native coin, any watched ERC-20, and any ERC-721 or ERC-1155 item you hold, straight from the wallet: recipient validation (shape and EIP-55 checksum), a Max derived from the same gas and fee numbers the transaction is built with, a fee estimate and an exact-call review before signing, then pending to confirmed with the transaction hash and a balance re-read from chain. Amounts are scaled by the asset's own decimals and never pass through a float; an amount with more precision than the asset can hold is refused rather than quietly rounded. Everything is signed by your own keyring and broadcast through your configured RPC - there is no hosted relayer.
- Requires an explicit in-extension approval for every connection, network change, token add, transaction, and message. Each approval screen names the requesting site, the network, chain ID and RPC URL the request will be sent to, and what the request actually does: from, to, value, gas and fee for a transaction, with the calldata decoded to a method name and named parameters where that can be done locally from standard ERC-20/721/1155 signatures. Anything it cannot decode with certainty is shown as raw hex and labelled undecoded - it never invents a decode, and it never fetches an ABI or consults a signature-lookup service. personal_sign messages are shown as readable text when the bytes are valid printable UTF-8 and as hex when they are not, and eth_signTypedData_v4 shows the domain, primary type and message fields. Connected sites can be revoked from the popup.
- Finds your NFTs on chains nobody indexes, from an NFTs tab: a chunked eth_getLogs sweep of your own configured RPC for incoming ERC-721 and ERC-1155 transfers, then a live ownerOf or balanceOf so only what you still hold is listed, plus add-by-contract-address and safeTransferFrom to send an item. Artwork is rendered only where it is stored on chain as a data: URI; an image hosted off chain (HTTP, IPFS, Arweave) is never fetched and never rewritten to a public gateway, because that would hand your address and IP to a third-party host. Those items show their collection, token ID, metadata name and a copyable URI instead of a broken image.
- Inspects and revokes token approvals from an Approvals tab: it finds every ERC-20 allowance, ERC-721/ERC-1155 setApprovalForAll operator, single-item ERC-721 approval, and Permit2 allowance the active account has granted, flags unlimited ones, and revokes them individually or in a batch (or sets an ERC-20/Permit2 allowance to an exact amount). Discovery is a chunked eth_getLogs sweep of your own configured RPC - not a hosted indexer - so it works on a local chain or a private fork, and every allowance shown is re-read from chain. This is a developer inspector, not a security product: it consults no exploit, phishing, or scam database and makes no judgement about whether a spender is safe.

### Power and control (and why that is different from MetaMask)

MetaMask is a consumer wallet, and it is good at that job.
It decides things on your behalf: it warns on or restricts unusual custom networks, it does not exist to pass arbitrary anvil_* or tenderly_* cheat RPCs straight through to your node, it layers on phishing, allowance, and scam heuristics, and it is not built for adding and discarding networks and tokens at speed.
Those decisions are the right default for most people. They are also a wall between you and the chain when you know exactly what you want to do.

United Starship is a full-featured wallet in its own right: a BIP-39 HD wallet with multiple accounts, import by Secret Recovery Phrase or by private key, a network switcher over a bundled catalog of common EVM networks, and a bundled token catalog.
What sets it apart is not a shorter feature list - it is that it gets out of your way.
It passes your configured RPC through verbatim (including cheat and dev methods), it lets you add any network and any token without a blocklist, and it will sign against any chain you select.

The responsibility that comes with that is stated plainly and permanently rather than hidden: a slim caution bar reading "Verify the RPC URL and chain ID before you connect or sign. No network or phishing checks stand in the way." sits on every popup, approval, and onboarding screen, and every approval screen names the chain ID and RPC URL the request is going to.
What this wallet will not do is claim checks it does not perform.

By default it only claims window.ethereum when no other provider is present, so it coexists with MetaMask through EIP-6963 rather than replacing it (the provider is always reachable as window.ussEthereum, and an opt-in localStorage flag can claim the legacy window.ethereum slot if you want it to).

### What it deliberately does NOT do

- No analytics, no telemetry, no tracking.
- No price, portfolio, token-list, phishing, scam-scoring, or simulation service.
- No approval risk scoring, exploit database, or hosted approval indexer. The approvals inspector only reports what your own RPC returns.
- No hosted wallet API and no external detection service. Approval screens state this literally: "Check the chain ID and RPC URL above before you approve. United Starship sends this request to that endpoint exactly as written: it does not simulate, block, score, or forward it to any external service."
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

Published by Callister Inc. Open source (MIT): https://github.com/Callister-Inc/united-starship

## Single-purpose statement

United Starship has a single purpose: it is an EVM wallet that holds the user's keys and acts on the user's instructions against the EVM networks the user configures.
Everything it does serves that purpose: it exposes a standard EIP-1193 / EIP-6963 provider to dapps the user connects, forwards RPC calls (including developer and cheat methods) verbatim to the endpoint the user configures, lets the user add arbitrary networks and tokens, inspects and revokes the token approvals the account has granted on that endpoint, and signs transactions and messages with the keys the user creates or imports.
It adds no third-party service to that path.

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

The single purpose is being a wallet: it holds keys the user creates or imports and acts on the user's instructions against the EVM networks the user configures.
What is deliberately absent is any layer that decides for the user - no network or token blocklist, no phishing or scam scoring, no simulation. The extension does not claim to provide those, and it says so on screen: a permanent caution bar on every popup, approval, and onboarding screen reads "Verify the RPC URL and chain ID before you connect or sign. No network or phishing checks stand in the way.", and every approval screen names the chain ID and RPC URL the request will be sent to before the user approves it.

Distribution note: the project's own README flags that a wallet which signs on live chains without consumer guardrails may warrant an unlisted listing; the maintainers plan to decide listed vs unlisted before submission.

Code-verification notes and minor discrepancies found while writing this copy:

- Encryption scope: only the vault (the Secret Recovery Phrase and any imported private keys) is encrypted (AES-256-GCM). The user's public account metadata, networks, tokens, and site permissions are stored in chrome.storage.local as plaintext JSON. All of it is local and none of it is transmitted, but the copy is careful to say only the vault is encrypted, not "all local data."
- window.ethereum: the internally supplied fact said the provider claims window.ethereum "only when no other provider is present." The code additionally supports an opt-in override: if the user sets localStorage['uss:legacy-provider']='true', the provider will claim the legacy window.ethereum slot on the next page load even when another provider exists. The listing reflects the default (claim only when absent) and discloses the opt-in.
- On-screen caution: the caution bar in popup.html, approval.html, and onboarding.html reads "Verify the RPC URL and chain ID before you connect or sign. No network or phishing checks stand in the way." It is identical on all three surfaces, always present, and not dismissible. It is deliberately a slim informational bar rather than an alarm.
- The approval-screen sentence quoted in this listing is reproduced verbatim from src/approval.ts, as is the caution-bar wording from the three HTML surfaces.
- Approval screens also render the active network name, chain ID and RPC URL from the approval record itself (stamped when the request is queued in src/background.ts), so what the user verifies is the endpoint the request will actually be sent to.
