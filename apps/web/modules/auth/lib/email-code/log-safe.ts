/** Error class from the error's name only. Messages can carry the address or provider detail. */
export const classifyError = (error: unknown): string =>
  error instanceof Error && /^[A-Za-z0-9_]{1,64}$/.test(error.name) ? error.name : "unknown";
