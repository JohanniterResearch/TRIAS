// Failed explicit actions can be retried on this screen; nothing is queued.
export class PatientWriteAction {
  private pending?: { contents: string; writeId: string };

  key(contents: unknown): string {
    const serialized = JSON.stringify(contents);
    if (this.pending?.contents !== serialized)
      this.pending = { contents: serialized, writeId: crypto.randomUUID() };
    return this.pending!.writeId;
  }

  complete(): void {
    this.pending = undefined;
  }
}
