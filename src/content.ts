const PAGE_REQUEST = 'UNSAFE_WALLET_PAGE_REQUEST';
const PAGE_RESPONSE = 'UNSAFE_WALLET_PAGE_RESPONSE';
const PAGE_EVENT = 'UNSAFE_WALLET_PAGE_EVENT';

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.data?.target !== PAGE_REQUEST) return;
  const { id, method, params } = event.data as { id: string; method: string; params?: unknown[] };
  void chrome.runtime.sendMessage({
    target: 'BACKGROUND',
    type: 'PROVIDER_REQUEST',
    id,
    method,
    params: params ?? [],
    origin: location.origin,
  }).then((response) => {
    window.postMessage({ target: PAGE_RESPONSE, id, ...response }, '*');
  }).catch((error: unknown) => {
    window.postMessage({
      target: PAGE_RESPONSE,
      id,
      error: { code: 4900, message: error instanceof Error ? error.message : 'Wallet unavailable' },
    }, '*');
  });
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.target !== 'CONTENT' || message?.type !== 'PROVIDER_EVENT') return;
  window.postMessage({ target: PAGE_EVENT, event: message.event, data: message.data }, '*');
});
