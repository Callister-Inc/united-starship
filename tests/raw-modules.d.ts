// Lets tests import source files as raw strings (Vite/vitest `?raw` loader),
// used by static-invariant guards such as offscreen-isolation.test.ts.
declare module '*?raw' {
  const content: string;
  export default content;
}

// The eager `?raw` form of Vite's glob import, used by catalog.test.ts to assert every
// catalog logo is a real, locally bundled SVG. (The project ships no @types/node, so
// tests reach the filesystem through the bundler rather than node:fs.)
interface ImportMeta {
  glob(pattern: string, options: { eager: true; query: '?raw'; import: 'default' }): Record<string, string>;
}

declare module 'qrcode-generator' {
  interface QRCode { addData(data: string): void; make(): void; getModuleCount(): number; isDark(row: number, col: number): boolean }
  export default function qrcode(typeNumber: number, errorCorrectionLevel: string): QRCode;
}
