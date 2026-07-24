// Lets tests import source files as raw strings (Vite/vitest `?raw` loader),
// used by static-invariant guards such as offscreen-isolation.test.ts.
declare module '*?raw' {
  const content: string;
  export default content;
}
