import assert from 'node:assert/strict';
/** Static hosting may hydrate the reviewed controls, never the event inventory. */
export function assertStaticProgramme(html) {
  const saved = html.match(/data-generated-at="([^"]+)"/)?.[1];
  assert(
    saved && Number.isFinite(Date.parse(saved)),
    'Validated real-data programme timestamp required',
  );
  const openings = [...html.matchAll(/<astro-island\b[^>]*>/g)];
  const islands = [...html.matchAll(/<astro-island\b[\s\S]*?<\/astro-island>/g)];
  assert(
    openings.length <= 1 && islands.length === openings.length,
    'Only one bounded controls island is allowed',
  );
  if (islands.length) {
    assert.match(
      openings[0][0],
      /\bcomponent-export="LiveProgrammeFilters"/,
      'Only reviewed filter controls may hydrate',
    );
    assert.match(
      openings[0][0],
      /\bclient="load"/,
      'Controls must use the reviewed hydration policy',
    );
    assert.doesNotMatch(
      islands[0][0],
      /data-event-id=/,
      'Event inventory must stay outside hydration',
    );
  }
}
