import { readFileSync } from 'node:fs';
import { LocalDateSchema, SourceOutcomeSchema } from '@raus-in-berlin/events';
import { DomHandler, DomUtils, Parser } from 'htmlparser2';
import { z } from 'zod';
import {
  adapter,
  bundle,
  registry,
} from '../dist/generated-venues/bka-theater/bka-theater-programme-v12/adapter.js';
import { ReplayInputSchema } from '../dist/maintenance/venue-contract.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';
import { type RedundantAttributeRecipe } from './independent-repair-expectation.ts';
import { rootClassRepairs } from './root-class-repair.ts';

const entry = 'https://www.bka-theater.de/spielplan.php';
const oldToken = 'event-wrapper';
const wrapperClass = (token: string) => token === oldToken || token.startsWith('event-wrapper-v');
const versionedWrapper = /^event-wrapper-v[1-9][0-9]{0,3}$/;
const path = 'tests/fixtures/bka-theater/programme-v1-replay.json';

const recipe: RedundantAttributeRecipe = {
  bundleHash: '1999c1f9acdbf9aeb004493f8f26469eecea2bae19b8f4dcdf5f42fb078eec9b',
  installed: { adapter, bundle, registry },
  entry,
  failure: 'bka-programme-card-layout',
  failureLocator: 'response',
  nativeId(locator) {
    if (locator === '.bka-spielplan-section') return null;
    return /^data-tid:(\d+)$/.exec(locator)?.[1];
  },
  corroborateInventory(prior, failed) {
    const before = inventory(prior.body, false);
    const after = inventory(failed.body, true);
    const shape = (page: typeof before) => ({
      months: page.months,
      rows: page.rows.map(({ id, day, off }) => [id, day, off]),
    });
    requireInventory(canonical(shape(before)) === canonical(shape(after)));

    const inScope = (day: string, scope: typeof prior.scope) =>
      scope.kind === 'date-bounded' &&
      (!scope.from || day >= scope.from) &&
      (!scope.to || day <= scope.to);
    const priorIds = new Map(
      before.rows
        .filter(({ day, off }) => !off && inScope(day, prior.scope))
        .map((r) => [r.id, r.day]),
    );
    for (const { identity, facts } of prior.observations) {
      const id = identity.nativePerformanceId;
      requireInventory(
        id &&
          identity.keyStrength === 'native_performance_id' &&
          priorIds.get(id) === facts.schedule.show?.localDate &&
          priorIds.delete(id),
      );
    }
    const retainedNativeIds = new Set(
      after.rows.filter(({ day, off }) => !off && inScope(day, failed.scope)).map(({ id }) => id),
    );
    requireInventory(priorIds.size === 0 && retainedNativeIds.size > 0);

    // Replace only the proven raw spans. Every other character is copied verbatim.
    const newToken = after.wrapper;
    const parts: string[] = [];
    let cursor = 0;
    for (const { offset } of after.rows) {
      requireInventory(
        offset >= cursor && failed.body.slice(offset, offset + newToken.length) === newToken,
      );
      parts.push(failed.body.slice(cursor, offset), oldToken);
      cursor = offset + newToken.length;
    }
    parts.push(failed.body.slice(cursor));
    requireInventory(parts.map((part, i) => (i % 2 ? newToken : part)).join('') === failed.body);
    return { normalized: parts.join(''), retainedNativeIds };
  },
};

function requireInventory(condition: unknown): asserts condition {
  if (!condition) throw Error('Unsupported programme inventory');
}

type Element = ReturnType<typeof DomUtils.findAll>[number];
const words = (value: string | undefined) => value?.split(/[\t\n\f\r ]+/) ?? [];
const hasClass = (node: Element, token: string) => words(node.attribs.class).includes(token);

function inventory(body: string, renamed: boolean) {
  // Inspect structural attributes before the tolerant DOM drops duplicates, and
  // distinguish real end tags from the parser's implicit closure at truncation.
  const seen = new Set<string>();
  const closed = new Set<number>();
  const handler = new (class extends DomHandler {
    onattribute(name: string) {
      if (
        !['class', 'id', 'rel', 'href', 'data-tid', 'data-month', 'data-eventdate'].includes(name)
      )
        return;
      requireInventory(!seen.has(name));
      seen.add(name);
    }
    override onopentag(name: string, attrs: Record<string, string>) {
      seen.clear();
      super.onopentag(name, attrs);
    }
    override onclosetag(_name?: string, implied?: boolean) {
      const start = this.tagStack.at(-1)?.startIndex;
      if (!implied && start != null) closed.add(start);
      super.onclosetag();
    }
  })(undefined, { withStartIndices: true, withEndIndices: true });
  new Parser(handler).end(body);
  const nodes = DomUtils.findAll(() => true, handler.dom);
  const explicit = (node: Element) => node.startIndex !== null && closed.has(node.startIndex);
  const [main, extraMain] = nodes.filter(({ name }) => name === 'main');
  const [footer, extraFooter] = nodes.filter(({ name }) => name === 'footer');
  const [menu, extraMenu] = nodes.filter((n) => hasClass(n, 'bka-spielplan-menue-monate'));
  requireInventory(
    main &&
      !extraMain &&
      footer &&
      !extraFooter &&
      menu &&
      !extraMenu &&
      explicit(main) &&
      explicit(footer) &&
      explicit(menu) &&
      main.endIndex !== null &&
      footer.startIndex !== null &&
      main.endIndex < footer.startIndex &&
      /^\s*(?:<!-- footer start -->\s*)?$/.test(body.slice(main.endIndex + 1, footer.startIndex)) &&
      !nodes.some((n) => words(n.attribs.rel).includes('next')),
  );

  const sections = nodes.filter((n) => hasClass(n, 'bka-spielplan-section'));
  const months = sections.map((n) => n.attribs.id);
  const advertised = DomUtils.findAll((n) => n.name === 'a', menu.children).map(
    (n) => n.attribs.href,
  );
  requireInventory(
    months.length &&
      advertised.length === months.length &&
      new Set(months).size === months.length &&
      months.every(
        (month) =>
          /^month\d{4}(0[1-9]|1[0-2])$/.test(month ?? '') && advertised.includes(`#${month}`),
      ),
  );

  const ids = new Set<string>();
  const dates = new Set<Element>();
  const cards = new Set<Element>();
  let wrapper: string | undefined;
  const rows = sections.flatMap((section) => {
    // Walk ancestors rather than accepting nested programme sections or cards.
    let parent = section.parent;
    while (parent && parent !== main && !sections.includes(parent as Element))
      parent = parent.parent;
    requireInventory(section.name === 'section' && explicit(section) && parent === main);
    const children = DomUtils.findAll((n) => hasClass(n, 'bka-spielplan-row'), section.children);
    requireInventory(children.length > 0);
    return children.map((card) => {
      const id = card.attribs['data-tid'];
      const month = section.attribs.id;
      const [dateNode, otherDate] = DomUtils.findAll(
        (n) => Object.hasOwn(n.attribs, 'data-eventdate'),
        card.children,
      );
      const raw = dateNode?.attribs['data-eventdate'];
      const classes = words(card.attribs.class);
      const [token, extraToken] = classes.filter(wrapperClass);
      const cardMonth = card.attribs['data-month'];
      requireInventory(
        card.name === 'div' &&
          explicit(card) &&
          card.startIndex !== null &&
          token &&
          !extraToken &&
          (renamed ? versionedWrapper.test(token) : token === oldToken) &&
          (wrapper === undefined || wrapper === token) &&
          classes.filter((c) => c === 'bka-spielplan-row').length === 1 &&
          id &&
          /^\d+$/.test(id) &&
          !ids.has(id) &&
          dateNode &&
          !otherDate &&
          hasClass(dateNode, 'event-date') &&
          !dates.has(dateNode) &&
          !DomUtils.existsOne((n) => hasClass(n, 'bka-spielplan-row'), card.children) &&
          raw &&
          /^\d{8}$/.test(raw) &&
          `month${raw.slice(0, 6)}` === month &&
          (cardMonth === undefined || cardMonth === month),
      );
      wrapper = token;
      const day = LocalDateSchema.parse(`${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`);

      const opening = /^<div\b(?:[^'"<>]|"[^"]*"|'[^']*')*>/i.exec(
        body.slice(card.startIndex),
      )?.[0];
      // Tokenize whole attributes so a class-like string inside another value is never edited.
      const attr = /\s+([^\s=/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gy;
      attr.lastIndex = 4;
      let offset = -1;
      for (let match; opening && (match = attr.exec(opening));) {
        if (match[1]?.toLowerCase() !== 'class') continue;
        const quoted = match[2];
        requireInventory(
          quoted && /^['"]/.test(quoted) && quoted.slice(1, -1) === card.attribs.class,
        );
        const at = [...quoted.slice(1, -1).matchAll(/[^\t\n\f\r ]+/g)].find((m) => m[0] === token);
        requireInventory(at);
        offset = card.startIndex + attr.lastIndex - quoted.length + 1 + at.index;
      }
      requireInventory(offset >= 0);
      ids.add(id);
      cards.add(card);
      dates.add(dateNode);
      return { id, day, off: hasClass(card, 'bka-spielfrei'), offset };
    });
  });
  requireInventory(
    nodes.every(
      (n) =>
        (!(
          hasClass(n, 'bka-spielplan-row') ||
          words(n.attribs.class).some(wrapperClass) ||
          Object.hasOwn(n.attribs, 'data-tid')
        ) ||
          cards.has(n)) &&
        (!Object.hasOwn(n.attribs, 'data-eventdate') || dates.has(n)),
    ),
  );
  requireInventory(wrapper);
  return { months, rows, wrapper };
}

const cases = z.array(
  z.strictObject({ id: z.string(), input: ReplayInputSchema, expected: SourceOutcomeSchema }),
);
const fixture = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const installedCases = cases.parse(JSON.parse(fixture));
const seed = installedCases.find(({ id }) => id === 'previous-good')!;

// Independent synthetic card: no current or retained incident supplies any bytes or facts.
const syntheticId = '900001';
const title = 'Synthetic late show';
const runId = 'run:bka-synthetic-wrapper-rename';
const body = `<div class="bka-spielplan-menue-monate"><a href="#month202612">December</a></div><main><section class="bka-spielplan-section" id="month202612"><div class="bka-spielplan-row event-wrapper-v2" data-tid="900001"><div class="bka-spielplan-zeit"><span class="event-date" data-eventdate="20261218">18.12.</span><span class="event-time">17:30</span></div><a class="event-title" href="/prg/1?tid=900001"><h2>Synthetic late show</h2></a></div></section></main><footer></footer>`;
const captureHash = digest(body);
const rebound = SourceOutcomeSchema.parse(
  JSON.parse(
    JSON.stringify(seed.expected, (key, value) => {
      if (key === 'captureHash') return captureHash;
      if (key === 'runId' || key === 'lastConfirmedRunId') return runId;
      if (key === 'locator' && value === 'data-tid:4764') return `data-tid:${syntheticId}`;
      return value;
    }),
  ),
);
const sample = rebound.observations[0]!;
const occurrenceKey = `native:${syntheticId}`;
const eventUrl = `https://www.bka-theater.de/prg/1?tid=${syntheticId}`;
const facts = { ...sample.facts, title };
const synthetic = cases.element.parse({
  id: 'synthetic-wrapper-rename',
  input: { ...seed.input, runId, responses: [{ ...seed.input.responses[0], body, captureHash }] },
  expected: {
    ...rebound,
    observations: [
      {
        ...sample,
        eventUrl,
        facts,
        id: `observation:${digest(canonical([sample.identity.sourceId, occurrenceKey]))}`,
        identity: { ...sample.identity, occurrenceKey, nativePerformanceId: syntheticId },
        payloadHash: digest(canonical({ ...facts, eventUrl, detailUrl: null, ticketUrls: [] })),
      },
    ],
  },
});

const contradictoryBody = body.replace(
  'data-tid="900001"',
  'data-month="month202611" data-tid="900001"',
);
const contradictoryHash = digest(contradictoryBody);
const contradictoryRun = 'run:bka-synthetic-wrapper-contradiction';
const contradictory = cases.element.parse({
  id: 'synthetic-wrapper-contradiction',
  input: {
    ...synthetic.input,
    runId: contradictoryRun,
    responses: [
      { ...synthetic.input.responses[0], body: contradictoryBody, captureHash: contradictoryHash },
    ],
  },
  expected: JSON.parse(
    JSON.stringify(
      installedCases.find(({ id }) => id === 'contradictory-card-month')!.expected,
      (key, value) => {
        if (key === 'captureHash') return contradictoryHash;
        if (key === 'runId') return contradictoryRun;
        if (key === 'scope' || key === 'requestedScope') return synthetic.input.scope;
        return value;
      },
    ),
  ),
});

const controls = (['held-out', 'previous-good'] as const).map((split) => ({
  ...installedCases.find(({ id }) => id === split)!,
  split,
  productionGroup: `public-bka-${split}`,
}));
const additions = ',\n' + JSON.stringify([synthetic, contradictory], null, 2).slice(2) + '\n';
// The exact staged fixture also loads during successor CI. Do not append the cases again.
const bytes = Buffer.from(
  fixture.endsWith(additions)
    ? fixture
    : fixture.slice(0, fixture.lastIndexOf(']')).trimEnd() + additions,
);

export const activeRepair = {
  recipe,
  excerpt:
    'Synthetic layout example: <div class="bka-spielplan-row event-wrapper-v2" data-tid="900001">…</div>. Keep the programme row marker and recognize either the original event-wrapper token or an exact event-wrapper-vN token, where N is a decimal integer from 1 to 9999 without leading zeros. Require one wrapper token per row and the same wrapper token on every row of the page. Preserve inventory closure, identity, coverage, and fact checks.',
  publicFixture: {
    path,
    bytes,
    sha256: 'ec771afefdc7982a510ed6ce98a5f4f0707810995bb8769fad0d05dd07197c75',
  },
  controls: [
    ...controls,
    ...[synthetic, contradictory].map((control) => ({
      ...control,
      split: 'changed-layout' as const,
      productionGroup: 'synthetic-bka-wrapper-rename',
    })),
  ].map((control) => ({
    ...control,
    // Isolated replay uses the bundle's version. replayCases binds the installed hash itself.
    expected: { ...control.expected, adapterVersion: bundle.registry.sources[0]!.adapterVersion },
  })),
  predecessorPromotionHash: 'd26829ae489eb1c1e0921c624a8de96b8e0ae9b069838b58c262b328a4b9957f',
  version: 'bka-theater-programme-v13',
};

// The caller selects a plan only if its pinned predecessor still matches the active installation.
export const activeRepairs: readonly (typeof activeRepair)[] = [activeRepair, ...rootClassRepairs];
