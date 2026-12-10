import { Component, computed, input, output } from '@angular/core';
import {
  BODY_VIEW_BOXES,
  bodyRegionsFor,
  legacyBodyParts,
  type BodyRegionKey,
  type BodyView,
} from './body-regions';

@Component({
  selector: 'app-body-region-map',
  template: `
    <figure class="region-figure">
      <figcaption>
        <strong class="view-title">{{
          view() === 'front' ? 'Vorderansicht' : 'Rückansicht'
        }}</strong>
        <span>Seitenangaben aus Sicht der Person</span>
      </figcaption>
      <div class="region-sides" aria-label="Körperseiten im Bild">
        <span>{{ view() === 'front' ? 'Rechts' : 'Links' }}</span>
        <span>{{ view() === 'front' ? 'Links' : 'Rechts' }}</span>
      </div>
      <svg
        class="region-svg"
        [attr.viewBox]="viewBoxes[view()]"
        role="group"
        [attr.aria-label]="view() === 'front' ? 'Körper Vorderseite' : 'Körper Rückseite'"
      >
        @for (region of regions(); track region.id) {
          <g
            role="button"
            tabindex="0"
            [attr.data-region]="region.id"
            [attr.aria-label]="
              region.label +
              (view() === 'front' ? ' vorne' : ' hinten') +
              (!recorded(region.id) ? ', nicht erfasst' : '')
            "
            [attr.aria-pressed]="marked(region.id)"
            [class.marked]="marked(region.id)"
            [class.unrecorded]="!recorded(region.id)"
            (click)="selected.emit(region.id)"
            (keydown.enter)="selected.emit(region.id)"
            (keydown.space)="$event.preventDefault(); selected.emit(region.id)"
          >
            <title>{{ region.label }}</title>
            @switch (region.svg.element) {
              @case ('ellipse') {
                <ellipse
                  [attr.cx]="region.svg.attributes['cx']"
                  [attr.cy]="region.svg.attributes['cy']"
                  [attr.rx]="region.svg.attributes['rx']"
                  [attr.ry]="region.svg.attributes['ry']"
                />
              }
              @case ('rect') {
                <rect
                  [attr.x]="region.svg.attributes['x']"
                  [attr.y]="region.svg.attributes['y']"
                  [attr.width]="region.svg.attributes['width']"
                  [attr.height]="region.svg.attributes['height']"
                  [attr.transform]="region.svg.attributes['transform']"
                />
              }
              @case ('path') {
                <path [attr.d]="region.svg.attributes['d']" />
              }
            }
          </g>
        }
      </svg>
    </figure>
    <p>
      Grau: nicht markiert; gestrichelt: nicht erfasst. Eine fehlende Markierung ist kein
      bestätigter Negativbefund.
    </p>
    <details>
      <summary>Regionen als Liste bedienen</summary>
      @for (region of regions(); track region.id) {
        <button
          type="button"
          [attr.aria-pressed]="marked(region.id)"
          (click)="selected.emit(region.id)"
        >
          {{ region.label }}:
          {{
            !recorded(region.id)
              ? 'nicht erfasst'
              : marked(region.id)
                ? 'markiert'
                : 'nicht markiert'
          }}
        </button>
      }
    </details>
    @if (showLegacy() && legacy().length) {
      <aside aria-label="Altdaten der Körperkarte">
        <h4>Altdaten – ohne automatische Zuordnung</h4>
        <p>
          Diese Einträge bleiben unverändert erhalten. Auch bei gleichen Schlüsseln ist die
          historische Seitenwahl nicht nachträglich gesichert.
        </p>
        <ul>
          @for (entry of legacy(); track entry[0]) {
            <li>{{ entry[0] }}: {{ entry[1] }} ({{ entry[1] ? 'markiert' : 'nicht markiert' }})</li>
          }
        </ul>
      </aside>
    }
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .region-figure {
      width: min(100%, 25rem);
      margin: 0 auto 1rem;
    }
    figcaption {
      text-align: center;
    }
    .view-title {
      display: block;
      margin-bottom: 0.25rem;
      font-size: 1.25rem;
    }
    .region-sides {
      display: flex;
      justify-content: space-between;
      gap: 1rem;
      padding: 0.5rem;
      font-size: 1.125rem;
      font-weight: 700;
    }
    .region-svg {
      display: block;
      width: min(100%, 25rem);
      max-height: 70vh;
      margin: 0 auto;
      background: var(--region-background, white);
    }
    g {
      fill: var(--region-fill, #808080);
      stroke: var(--region-stroke, black);
      stroke-width: 1;
      cursor: pointer;
    }
    g.marked {
      fill: var(--region-marked, #b3261e);
    }
    g.unrecorded {
      fill: var(--region-unrecorded, #f0f0f0);
      stroke-dasharray: 1.5 1;
    }
    g:focus {
      outline: none;
      stroke: var(--region-focus, #005fcc);
      stroke-width: 2;
    }
    details button {
      display: block;
      margin: 0.25rem 0;
      width: 100%;
      min-height: 2.75rem;
      text-align: left;
    }
    aside {
      border-left: 0.25rem solid #946200;
      padding: 0.5rem 1rem;
      overflow-wrap: anywhere;
    }
  `,
})
export class BodyRegionMap {
  readonly parts = input.required<Record<string, number>>();
  readonly view = input<BodyView>('front');
  readonly showLegacy = input(true);
  readonly selected = output<BodyRegionKey>();
  protected readonly viewBoxes = BODY_VIEW_BOXES;
  protected readonly regions = computed(() => bodyRegionsFor(this.view()));
  protected readonly legacy = computed(() => legacyBodyParts(this.parts()));
  protected recorded = (key: string) => Object.hasOwn(this.parts(), key);
  protected marked = (key: string) => Boolean(this.parts()[key]);
}
