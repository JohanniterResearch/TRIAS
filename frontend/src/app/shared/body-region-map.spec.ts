import { TestBed } from '@angular/core/testing';
import { BODY_REGIONS, bodyRegionsFor, canonicalBodyParts } from './body-regions';
import { BodyRegionMap } from './body-region-map';

describe('PLS region map', () => {
  it('has 59 unique regions and stable historical IDs, split 30/29', () => {
    expect(new Set(BODY_REGIONS.map((r) => r.id)).size).toBe(59);
    expect(bodyRegionsFor('front')).toHaveLength(30);
    expect(bodyRegionsFor('back')).toHaveLength(29);
    expect(BODY_REGIONS.map((r) => r.plsFieldId).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 59 }, (_, i) => i + 100),
    );
  });

  it('renders every shape in fixed order independently of sparse or reversed API responses', () => {
    const fixture = TestBed.createComponent(BodyRegionMap);
    fixture.componentRef.setInput('parts', { mund: 1, kopf_vorne: 0 });
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const shapes = () => [...root.querySelectorAll('svg g')];
    expect(shapes().map((g) => g.getAttribute('data-region'))).toEqual(
      bodyRegionsFor('front').map((r) => r.id),
    );
    expect(root.querySelector('[data-region="mund"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('[data-region="hals_vorne"]')?.getAttribute('aria-label')).toContain(
      'nicht erfasst',
    );
    fixture.componentRef.setInput('parts', { kopf_vorne: 0, mund: 1 });
    fixture.detectChanges();
    expect(shapes()).toHaveLength(30);
    expect(shapes().findIndex((g) => g.getAttribute('data-region') === 'kopf_vorne')).toBeLessThan(
      shapes().findIndex((g) => g.getAttribute('data-region') === 'mund'),
    );
  });

  it('keeps patient left on image right in front and image left in back; emits exact IDs by keyboard and click', () => {
    const fixture = TestBed.createComponent(BodyRegionMap);
    fixture.componentRef.setInput('parts', {});
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const selected = vi.fn();
    expect(root.querySelector('figcaption')?.textContent).toContain('Vorderansicht');
    expect(root.querySelector('figcaption')?.textContent).toContain(
      'Seitenangaben aus Sicht der Person',
    );
    expect(
      [...root.querySelectorAll('.region-sides span')].map((s) => s.textContent?.trim()),
    ).toEqual(['Rechts', 'Links']);
    expect(root.querySelector('svg .region-sides')).toBeNull();
    fixture.componentInstance.selected.subscribe(selected);
    const left = root.querySelector('[data-region="hand_links_vorne"]')!;
    const right = root.querySelector('[data-region="hand_rechts_vorne"]')!;
    expect(Number(left.querySelector('ellipse')?.getAttribute('cx'))).toBeGreaterThan(52);
    expect(Number(right.querySelector('ellipse')?.getAttribute('cx'))).toBeLessThan(52);
    left.dispatchEvent(new MouseEvent('click'));
    right.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    const space = new KeyboardEvent('keydown', { key: ' ', cancelable: true });
    left.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(true);
    expect(selected.mock.calls.map(([id]) => id)).toEqual([
      'hand_links_vorne',
      'hand_rechts_vorne',
      'hand_links_vorne',
    ]);
    fixture.componentRef.setInput('view', 'back');
    fixture.detectChanges();
    expect(root.querySelector('figcaption')?.textContent).toContain('Rückansicht');
    expect(
      [...root.querySelectorAll('.region-sides span')].map((s) => s.textContent?.trim()),
    ).toEqual(['Links', 'Rechts']);
    expect(root.querySelectorAll('svg g')).toHaveLength(29);
    expect(
      Number(root.querySelector('[data-region="hand_links_hinten"] ellipse')?.getAttribute('cx')),
    ).toBeLessThan(52);
  });

  it('shows legacy keys and exact values, while sparse admin payloads contain only canonical entries', () => {
    const parts = { gesaess_hinten: 1, bauch_vorne: 0, kopf_vorne: 1 };
    const fixture = TestBed.createComponent(BodyRegionMap);
    fixture.componentRef.setInput('parts', parts);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('gesaess_hinten: 1');
    expect(fixture.nativeElement.textContent).toContain('bauch_vorne: 0');
    expect(canonicalBodyParts(parts)).toEqual({ kopf_vorne: 1 });
    expect(parts).toEqual({ gesaess_hinten: 1, bauch_vorne: 0, kopf_vorne: 1 });
  });
});
