import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ApiClient } from '../../api/api-client';
import { ResponderStateStore } from '../services/responder-state';
import { PatientChoicePage } from './patient-choice-page';

describe('QR reassignment action identity', () => {
  it('passes one key for explicit retries and a new key after success or changed QR', () => {
    const reassign = vi.fn().mockReturnValue(throwError(() => new TypeError('offline')));
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiClient, useValue: { reassignPatientQrCode: reassign } },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ patientId: '7' }) } },
        },
        { provide: ResponderStateStore, useValue: { setPatient: vi.fn() } },
      ],
    });
    const page: any = TestBed.runInInjectionContext(() => new PatientChoicePage());
    page.reassignQr('same');
    page.reassignQr('same');
    expect(reassign.mock.calls[1][2]).toBe(reassign.mock.calls[0][2]);
    expect(reassign.mock.calls[0][2]).toMatch(/^[0-9a-f-]{36}$/);
    page.reassignQr('changed');
    expect(reassign.mock.calls[2][2]).not.toBe(reassign.mock.calls[1][2]);
    reassign.mockReturnValue(of({ id: 7 }));
    page.reassignQr('changed');
    page.reassignQr('changed');
    expect(reassign.mock.calls[4][2]).not.toBe(reassign.mock.calls[3][2]);
  });
});
