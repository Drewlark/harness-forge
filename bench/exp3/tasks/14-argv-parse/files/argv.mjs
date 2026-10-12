export class ArgError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArgError';
  }
}

export function parseArgs(argv, spec) {
  throw new Error('not implemented');
}
