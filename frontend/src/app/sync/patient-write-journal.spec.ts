import { PatientWriteJournal } from './patient-write-journal';

function result(value: unknown): IDBRequest {
  const req: any = { result: value };
  queueMicrotask(() => req.onsuccess?.());
  return req;
}

describe('PatientWriteJournal replay policy', () => {
  it('retires historical excluded orders across owners, preserving allowed and blocked orders', async () => {
    const kinds = [
      'qr-intake',
      'qr-reassign',
      'protocol-export',
      'respiration',
      'team',
      'admin-patient',
    ];
    const rows = kinds.flatMap((kind) =>
      ['current', 'other'].map((owner) => ({
        kind,
        owner,
        target: 7,
        body: {},
        writeId: crypto.randomUUID(),
      })),
    );
    const blocked = { ...rows[6], writeId: crypto.randomUUID(), blocked: true };
    rows.push(blocked);
    const journal = new PatientWriteJournal();
    const identity = (item: any) => JSON.stringify([item.kind, item.target, item.writeId]);
    const store = {
      getAll: () => result([...rows]),
      delete: (key: string) => {
        rows.splice(
          rows.findIndex((item) => identity(item) === key),
          1,
        );
        return result(undefined);
      },
    };
    (journal as any).withStore = async (_mode: string, work: any) => work(store);
    const pending = await journal.pending('current');
    expect(pending.map((item) => item.kind)).toEqual(['respiration', 'team', 'admin-patient']);
    expect(rows).toHaveLength(7);
    expect(rows).toContain(blocked);
    expect(rows.filter((item) => item.owner === 'other')).toHaveLength(3);
  });

  it.each(['qr-intake', 'qr-reassign', 'protocol-export'] as const)(
    'does not persist a new %s order',
    async (kind) => {
      const journal = new PatientWriteJournal();
      const storage = vi.fn();
      (journal as any).withStore = storage;
      await journal.put({
        kind,
        writeId: crypto.randomUUID(),
        target: 7,
        body: {},
        owner: 'current',
      });
      expect(storage).not.toHaveBeenCalled();
    },
  );
});
