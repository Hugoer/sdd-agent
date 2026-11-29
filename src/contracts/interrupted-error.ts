// Spec 8 (plan WP10): "this pass was interrupted, put it back". A shutdown, or a signal the bot didn't send
// (`SIGTERM` from a `nest start --watch` reload, `SIGINT`, `SIGHUP`). The failure rule never counts it as final,
// and the coding loop puts its event back with the attempt taken back.
export class InterruptedError extends Error {
  override readonly name = 'InterruptedError';
}
