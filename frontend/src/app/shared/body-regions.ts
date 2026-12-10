import catalog from '../../../../contract/body-regions.json';
import type { components } from '../api/openapi-types';

export type BodyRegionKey = components['schemas']['BodyRegionKey'];
export type BodyView = 'front' | 'back';
export interface BodyRegion {
  id: BodyRegionKey;
  label: string;
  view: BodyView;
  side: string | null;
  order: number;
  plsFieldId: number;
  svg: { element: string; attributes: Record<string, string | undefined> };
}
export const BODY_REGIONS = catalog.regions as BodyRegion[];
export const BODY_VIEW_BOXES = catalog.viewBoxes;
const keys = new Set<string>(BODY_REGIONS.map((region) => region.id));
export const isBodyRegionKey = (key: string): key is BodyRegionKey => keys.has(key);
export const bodyRegionsFor = (view: BodyView) =>
  BODY_REGIONS.filter((region) => region.view === view).sort((a, b) => a.order - b.order);
export const bodyRegionLabel = (key: string) =>
  BODY_REGIONS.find((region) => region.id === key)?.label ?? key.replaceAll('_', ' ');
// Retired keys are not in the catalog but can still come back with a replayed older order.
export const bodyRegionView = (key: string): BodyView =>
  BODY_REGIONS.find((region) => region.id === key)?.view ??
  (key.endsWith('_hinten') ? 'back' : 'front');
export const legacyBodyParts = (parts: Record<string, number>) =>
  Object.entries(parts).filter(([key]) => !isBodyRegionKey(key));
export const canonicalBodyParts = (parts: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(parts).filter(
      (entry): entry is [BodyRegionKey, 0 | 1] =>
        isBodyRegionKey(entry[0]) && (entry[1] === 0 || entry[1] === 1),
    ),
  );
