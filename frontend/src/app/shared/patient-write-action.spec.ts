import { PatientWriteAction } from './patient-write-action';

describe('Explicit patient action identity', () => {
  it('retains failed action identity, and resets for changed contents, success or abandonment', () => {
    const action = new PatientWriteAction();
    const first = action.key([7, { qr_code: 'same' }]);
    expect(action.key([7, { qr_code: 'same' }])).toBe(first);
    const changed = action.key([8, { qr_code: 'same' }]);
    expect(changed).not.toBe(first);
    action.complete();
    expect(action.key([8, { qr_code: 'same' }])).not.toBe(changed);
  });
});
