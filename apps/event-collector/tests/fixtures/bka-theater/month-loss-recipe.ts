import {
  LocalDateSchema,
  type CollectionScope,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import { DomUtils, parseDocument } from 'htmlparser2';
import {
  bundle,
  adapter,
  registry,
} from '../../../dist/generated-venues/bka-theater/bka-theater-programme-v11/adapter.js';
import { type RedundantAttributeRecipe } from '../../../acceptance/independent-repair-expectation.ts';

// BLE-669 reviewed this exact incumbent and a loss of *all* redundant card months.
// This inventory intentionally knows nothing about titles, URLs, times or notices.
export const monthLossRecipe = {
  bundleHash: '464a9e24285a53c6dbfb9631ae7a2e063e90058e8296ea3e10e6c995d4591fc0',
  installed: { bundle, adapter, registry },
  entry: 'https://www.bka-theater.de/spielplan.php',
  failure: 'bka-programme-card-layout',
  failureLocator: 'response',
  nativeId(locator: string) {
    if (locator === '.bka-spielplan-section') return null;
    return /^data-tid:(\d+)$/.exec(locator)?.[1];
  },
  corroborateInventory: corroborateMonthInventory,
} satisfies RedundantAttributeRecipe;

function requireInventory(condition: unknown): asserts condition {
  if (!condition) throw Error('Unsupported programme inventory');
}

type Element = ReturnType<typeof DomUtils.findAll>[number];
const hasClass = (node: Element, name: string) => node.attribs.class?.split(/\s+/).includes(name);

function inventory(html: string, absent: boolean) {
  const { children } = parseDocument(html, { withStartIndices: true, withEndIndices: true });
  const [main, anotherMain] = DomUtils.findAll((n) => n.name === 'main', children);
  const [footer, anotherFooter] = DomUtils.findAll((n) => n.name === 'footer', children);
  requireInventory(
    main &&
      !anotherMain &&
      main.endIndex !== null &&
      footer &&
      !anotherFooter &&
      footer.endIndex !== null,
  );
  // A tolerant HTML parser may synthesize end tags. Require the actual terminal markers.
  requireInventory(
    /^<\/main>\s*(?:<!-- footer start -->\s*)?<footer\b/i.test(
      html.slice(html.lastIndexOf('<', main.endIndex)),
    ) &&
      /^<\/footer>$/i.test(
        html.slice(html.lastIndexOf('<', footer.endIndex), footer.endIndex + 1),
      ) &&
      !DomUtils.existsOne((n) => !!n.attribs.rel?.split(/\s+/).includes('next'), children),
  );
  const [menu, anotherMenu] = DomUtils.findAll(
    (n) => !!hasClass(n, 'bka-spielplan-menue-monate'),
    children,
  );
  requireInventory(menu && !anotherMenu);
  const advertised = DomUtils.findAll((n) => n.name === 'a', menu.children).map(
    (n) => n.attribs.href,
  );
  const sections = DomUtils.findAll(
    (n) => n.name === 'section' && !!hasClass(n, 'bka-spielplan-section'),
    main.children,
  );
  const months = sections.map((n) => n.attribs.id);
  requireInventory(
    months.length &&
      new Set(months).size === months.length &&
      advertised.length === months.length &&
      months.every(
        (m) => /^month\d{4}(0[1-9]|1[0-2])$/.test(m ?? '') && advertised.includes(`#${m}`),
      ),
  );

  const cards = new Map<string, { day: string; off: boolean; insertion: number; month: string }>();
  for (const section of sections) {
    const month = section.attribs.id!;
    const rows = DomUtils.findAll((n) => !!hasClass(n, 'bka-spielplan-row'), section.children);
    requireInventory(rows.length);
    for (const row of rows) {
      const id = row.attribs['data-tid'];
      const [dayNode, otherDay] = DomUtils.findAll(
        (n) => Object.hasOwn(n.attribs, 'data-eventdate'),
        row.children,
      );
      const raw = dayNode?.attribs['data-eventdate'];
      requireInventory(
        id &&
          /^\d+$/.test(id) &&
          !cards.has(id) &&
          !otherDay &&
          raw &&
          /^\d{8}$/.test(raw) &&
          `month${raw.slice(0, 6)}` === month,
      );
      const day = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`;
      requireInventory(
        LocalDateSchema.safeParse(day).success &&
          row.name === 'div' &&
          hasClass(row, 'event-wrapper'),
      );
      // Only splice inside a recognized opening tag. In particular a duplicate attribute
      // must not disappear merely because the DOM parser retained only its first value.
      requireInventory(row.startIndex !== null && row.endIndex !== null);
      const opening = /^<div\s(?:[^'"<>]|"[^"]*"|'[^']*')*>/i.exec(html.slice(row.startIndex))?.[0];
      requireInventory(opening && row.startIndex + opening.length <= row.endIndex);
      requireInventory(
        [...opening.matchAll(/\sdata-month(?=[\s=>])/gi)].length === (absent ? 0 : 1) &&
          row.attribs['data-month'] === (absent ? undefined : month) &&
          [...opening.matchAll(/\sdata-tid(?=[\s=>])/gi)].length === 1,
      );
      cards.set(id, {
        day,
        month,
        insertion: row.startIndex + 4,
        off: !!hasClass(row, 'bka-spielfrei'),
      });
    }
  }
  requireInventory(
    DomUtils.findAll(
      (n) => !!(hasClass(n, 'event-wrapper') || hasClass(n, 'bka-spielplan-row')),
      main.children,
    ).length === cards.size,
  );
  return { months, cards };
}

function corroborateMonthInventory(
  prior: { body: string; scope: CollectionScope; observations: readonly SourceOccurrence[] },
  failed: { body: string; scope: CollectionScope },
) {
  const before = inventory(prior.body, false);
  const after = inventory(failed.body, true);
  requireInventory(before.months.join() === after.months.join());
  for (const [id, row] of after.cards) {
    const old = before.cards.get(id);
    requireInventory(old && old.day === row.day && old.off === row.off);
  }
  const inScope = (day: string, scope: CollectionScope) =>
    scope.kind === 'date-bounded' &&
    (!scope.from || day >= scope.from) &&
    (!scope.to || day <= scope.to);
  const ids = (page: typeof before, scope: CollectionScope) =>
    new Set([...page.cards].filter(([, r]) => !r.off && inScope(r.day, scope)).map(([id]) => id));
  const known = ids(before, prior.scope);
  const current = ids(after, failed.scope);
  const retained = prior.observations.filter((o) => {
    const { nativePerformanceId: id, keyStrength } = o.identity;
    const day = o.facts.schedule.show?.localDate;
    requireInventory(
      id &&
        day &&
        keyStrength === 'native_performance_id' &&
        known.delete(id) &&
        before.cards.get(id)?.day === day,
    );
    if (!inScope(day, failed.scope)) return false;
    requireInventory(current.delete(id));
    return true;
  });
  requireInventory(retained.length && !known.size && !current.size);

  const inserts = [...after.cards.values()].sort((a, b) => a.insertion - b.insertion);
  const parts: string[] = [];
  let offset = 0;
  for (const { insertion, month } of inserts) {
    parts.push(failed.body.slice(offset, insertion), ` data-month="${month}"`);
    offset = insertion;
  }
  parts.push(failed.body.slice(offset));
  // Interleave only fixed attributes and original slices; removing the odd parts is the inverse.
  requireInventory(parts.filter((_, i) => i % 2 === 0).join('') === failed.body);
  return {
    normalized: parts.join(''),
    retainedNativeIds: new Set(retained.map((o) => o.identity.nativePerformanceId!)),
  };
}
