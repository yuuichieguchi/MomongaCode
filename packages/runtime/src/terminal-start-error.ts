export class TerminalStartError extends Error {
  constructor(cause: string, options?: ErrorOptions) {
    super(cause, options);
    this.name = 'TerminalStartError';
  }
}
