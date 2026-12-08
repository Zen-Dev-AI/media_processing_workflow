// Vite (and so Vitest) can import a file's text with `?raw`. Only tests use it.
declare module '*?raw' {
  const text: string;
  export default text;
}
