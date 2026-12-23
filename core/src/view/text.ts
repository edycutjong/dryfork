/** Chain text is written by strangers: it reaches markup only through here. */
export const escapeText = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
