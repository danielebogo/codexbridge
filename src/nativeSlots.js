// A completed HTTP response or WebSocket handoff may leave the provider running for hours.
// Keep this limit per bridge, across providers, transports, turns and compactions.
export class NativeSlots {
  #active = 0;
  #limit;

  constructor(limit) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('limits.maxNativeProcesses must be a positive integer.');
    this.#limit = limit;
  }

  async run(start, reject) {
    if (this.#active >= this.#limit) {
      return reject('Bridge native process capacity reached. Retry after another turn completes or adjust limits.maxNativeProcesses.');
    }
    this.#active++;
    // Child close precedes session and transport cleanup. Wake a replacement
    // only after the original runner releases both the session and this slot.
    let finish;
    const nativeDone = new Promise((resolve) => { finish = resolve; });
    try {
      return await start(nativeDone);
    } finally {
      this.#active--;
      finish();
    }
  }
}
