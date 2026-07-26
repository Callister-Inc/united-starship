# United Starship - Data Safety / Privacy Practices Answers

Dashboard-ready answers for the Chrome Web Store "Privacy practices" and data-use form.
Publisher / data controller: **Callister Inc**.

In the Chrome Web Store sense, "collect" means transmitting user data off the user's device to the developer or a third party.
By that definition, United Starship collects nothing.
All of the extension's data (the encrypted vault - the Secret Recovery Phrase and any imported private keys - plus configured networks, added tokens, and per-site permissions) is stored locally in chrome.storage.local on the user's own device and is never transmitted to the developer or to any third party.
The extension's only runtime network egress is JSON-RPC requests to an RPC endpoint the user configures themselves. There is no developer-controlled server anywhere in its operation, and no third-party service is consulted about the user's networks, tokens, addresses, or transactions.

## Data category answers

For each standard category, the question is whether the extension collects or transmits that data to the developer or a third party.

- Personally identifiable information (name, email, address, ID, etc.): NOT collected, NOT transmitted.
- Financial and payment information: NOT collected, NOT transmitted. The extension has no payment flow; it signs transactions locally and submits them only to the user's configured RPC.
- Authentication information (passwords, credentials, keys): NOT collected, NOT transmitted. The Secret Recovery Phrase and any imported private keys are encrypted at rest locally (AES-256-GCM) and never leave the device; the passphrase is used only locally to derive the decryption key and is never stored or sent.
- Personal communications (emails, messages, etc.): NOT collected, NOT transmitted.
- Location: NOT collected, NOT transmitted.
- Web history: NOT collected, NOT transmitted. The extension stores the site origins the user explicitly connects to, but only locally on the device, and never transmits them.
- User activity (clicks, interactions, analytics): NOT collected, NOT transmitted. There is no analytics or telemetry of any kind.
- Website content (text, images, page data): NOT collected, NOT transmitted. The content scripts only expose the wallet provider and relay provider messages; they do not read or send page content.

## Required certifications

- We do NOT sell or share user data with third parties: certified true. No data is sold or shared with anyone; all data stays on the user's device.
- We do NOT use or transfer user data for purposes unrelated to the extension's single purpose: certified true. The extension performs no data transfer to the developer at all, and everything it does serves its single purpose (a wallet that holds the user's keys and acts on the user's instructions against user-configured EVM networks).
- We do NOT use or transfer user data to determine creditworthiness or for lending purposes: certified true. The extension does no such thing.

## Encryption in transit

Answered honestly: the extension does not send user data to any developer-controlled server, so there is no developer endpoint to encrypt to.
The extension's only outbound requests are JSON-RPC calls to whatever RPC URL the user configures.
That URL is chosen by the user and may be plaintext http (for example a localhost development node such as http://127.0.0.1:8545) or https (for example a remote fork).
The extension does not force or guarantee TLS on that connection because the destination is under the user's control, not the developer's.

## Encryption at rest

The Secret Recovery Phrase and any imported private keys are stored encrypted at rest on the user's device using AES-256-GCM, with the encryption key derived by PBKDF2-SHA-256 (310,000 iterations) from a user-chosen passphrase.
The encrypted vault is never transmitted.
The user's networks, tokens, and site permissions are stored locally as ordinary (unencrypted) data in chrome.storage.local and are likewise never transmitted.
