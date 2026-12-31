/** Raised only before an archive, checksum or manifest has been published. */
export class RecoverySourcesChanged extends Error {
  constructor() {
    super('Recovery sources changed during backup. Retry during a quiet interval.');
  }
}
