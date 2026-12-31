import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LocalDateSchema,
  SourceOccurrenceIdSchema,
  SourceOutcomeSchema,
} from '@raus-in-berlin/events';
import { DomHandler, DomUtils, Parser } from 'htmlparser2';
import { z } from 'zod';
import * as slaughterhouse from '../dist/generated-venues/slaughterhouse/slaughterhouse-programme-v13/adapter.js';
import * as zosch from '../dist/generated-venues/zosch/zosch-programme-v12/adapter.js';
import { ReplayInputSchema } from '../dist/maintenance/venue-contract.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';
import { type RedundantAttributeRecipe } from './independent-repair-expectation.ts';

type Root = { tag: string; id?: string; token: string };

// Match parsed class/id attributes, and record the raw class value span before
// duplicate attributes are lost. No edits to other tags, attributes, or text.
function rootToken(body: string, root: Root, renamed: boolean) {
  const classes = new Map<number, { start: number; raw: string }>();
  const explicit = new Set<number>();
  const names = new Set<string>();
  let span: { start: number; raw: string } | undefined;
  const handler = new (class extends DomHandler {
    onattribute(name: string, value: string, quote?: string | null) {
      if (name !== 'class' && name !== 'id') return;
      assert(!names.has(name), 'Ambiguous structural attribute');
      names.add(name);
      if (name === 'class' && quote && body[parser.endIndex] === quote) {
        const start = parser.endIndex - value.length;
        const raw = body.slice(start, parser.endIndex);
        if (raw === value && body[start - 1] === quote) span = { start, raw };
      }
    }
    override onopentag(name: string, attrs: Record<string, string>) {
      if (span) classes.set(parser.startIndex, span);
      names.clear();
      span = undefined;
      super.onopentag(name, attrs);
    }
    override onclosetag(_name?: string, implied?: boolean) {
      const start = this.tagStack.at(-1)?.startIndex;
      if (!implied && start != null) explicit.add(start);
      super.onclosetag();
    }
  })(undefined, { withStartIndices: true });
  const parser = new Parser(handler);
  parser.end(body);
  const all = DomUtils.findAll(() => true, handler.dom);
  const [html, extraHtml] = all.filter((node) => node.name === 'html');
  const [container, extraContainer] = all.filter((node) =>
    root.id === undefined ? node.name === root.tag : node.attribs.id === root.id,
  );
  assert(
    html &&
      !extraHtml &&
      html.startIndex !== null &&
      explicit.has(html.startIndex) &&
      /<\/html\s*>\s*$/i.test(body) &&
      container?.name === root.tag &&
      !extraContainer &&
      container.startIndex !== null &&
      explicit.has(container.startIndex) &&
      DomUtils.findAll((n) => n === container, html.children).length === 1,
    'Unproved document closure',
  );
  const value = classes.get(container.startIndex);
  assert(value && value.raw === container.attribs.class, 'Unproved raw class attribute');
  const [word, extraWord] = [...value.raw.matchAll(/[^\t\n\f\r ]+/g)].filter(
    ([token]) => token === root.token || token!.startsWith(`${root.token}-v`),
  );
  assert(word && !extraWord, 'Ambiguous root class token');
  const token = word[0];
  assert(
    renamed
      ? token.startsWith(`${root.token}-v`) &&
          /^[1-9][0-9]{0,3}$/.test(token.slice(root.token.length + 2))
      : token === root.token,
    'Unsupported root class version',
  );
  return { token, at: value.start + word.index, container };
}

const cases = z.array(
  z.strictObject({ id: z.string(), input: ReplayInputSchema, expected: SourceOutcomeSchema }),
);
type Case = z.infer<typeof cases.element>;

function rootClassRepair(config: {
  installed: RedundantAttributeRecipe['installed'];
  bundleHash: string;
  predecessorPromotionHash: string;
  version: string;
  fixtureCount: number;
  fixtureHash: string;
  root: Root;
  failure: string;
  continuation: string;
  pauseCaseId?: string;
  pageLocator: string;
  nativeLocator: RegExp;
  synthetic: {
    body: string;
    sampleId: string;
    nativeId: string;
    locator: string;
    date: string;
    rawDateText: string;
    title: string;
    eventUrl?: string;
  };
}) {
  const { installed, root, bundleHash, failure, synthetic } = config;
  const entry = installed.bundle.registry.sources[0]!.entryUrls[0]!;
  const recipe: RedundantAttributeRecipe = {
    installed,
    bundleHash,
    entry,
    failure,
    failureLocator: 'response',
    nativeId(locator) {
      return locator === config.pageLocator ? null : config.nativeLocator.exec(locator)?.[1];
    },
    corroborateInventory(prior, failed) {
      const { scope } = failed;
      assert(
        prior.scope.kind === 'date-bounded' &&
          scope.kind === 'date-bounded' &&
          prior.scope.from &&
          scope.from &&
          prior.scope.from <= scope.from &&
          prior.scope.to === scope.to,
        'Unsupported scope change',
      );
      const { container } = rootToken(prior.body, root, false);
      const { at, token } = rootToken(failed.body, root, true);
      const normalized =
        failed.body.slice(0, at) + root.token + failed.body.slice(at + token.length);
      // A complete prior capture plus byte identity proves the entire retained
      // inventory, including out-of-scope rows, without trusting tolerant parsing.
      assert(normalized === prior.body, 'Programme bytes changed outside the root token');
      const ids = new Map<string, number>();
      for (const {
        attribs: { id },
      } of DomUtils.findAll((node) => !!node.attribs.id, container.children))
        if (id) ids.set(id, (ids.get(id) ?? 0) + 1);
      const retainedNativeIds = new Set<string>();
      const seen = new Set<string>();
      for (const { identity, facts } of prior.observations) {
        const id = identity.nativePerformanceId;
        const day = LocalDateSchema.parse(facts.schedule.show?.localDate);
        assert(
          id &&
            identity.keyStrength === 'native_performance_id' &&
            !seen.has(id) &&
            ids.get(id) === 1 &&
            day >= prior.scope.from &&
            (!scope.to || day <= scope.to),
          'Unproved native occurrence',
        );
        seen.add(id);
        if (day >= scope.from) retainedNativeIds.add(id);
      }
      assert(retainedNativeIds.size > 0, 'No retained native occurrences');
      return { normalized, retainedNativeIds };
    },
  };

  const path = installed.bundle.registry.providers[0]!.fixturePaths[0]!;
  const fixture = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const publicCases = cases.parse(JSON.parse(fixture)).slice(0, config.fixtureCount);
  const seed = publicCases.find(({ id }) => id === 'previous-good')!;
  const failureSeed = publicCases.find(({ id }) => id === 'changed-layout')!;
  const slug = installed.bundle.slug;
  const adapterVersion = installed.bundle.registry.sources[0]!.adapterVersion;
  const successId = 'synthetic-root-class-rename';
  const failureId = 'synthetic-root-class-continuation';
  const sample = seed.expected.observations.find(
    (o) => o.identity.nativePerformanceId === synthetic.sampleId,
  )!;
  const occurrenceKey = `native:${synthetic.nativeId}`;
  const eventUrl = synthetic.eventUrl ?? entry;
  const facts = {
    ...sample.facts,
    title: synthetic.title,
    schedule: {
      ...sample.facts.schedule,
      rawDateText: synthetic.rawDateText,
      show: {
        ...sample.facts.schedule.show!,
        localDate: synthetic.date,
        instant: synthetic.date + sample.facts.schedule.show!.instant!.slice(10),
      },
    },
  };

  function control(
    id: string,
    body: string,
    expected: Case['expected'],
    scope: Case['input']['scope'] = {
      kind: 'date-bounded',
      from: synthetic.date,
      to: synthetic.date,
    },
  ): Case {
    const runId = `run:${slug}-${id}`;
    const referenceTime = '2027-02-01T09:00:00.000Z';
    const captureHash = digest(body);
    return cases.element.parse({
      id,
      input: {
        ...seed.input,
        runId,
        referenceTime,
        scope,
        responses: [
          { ...seed.input.responses[0], body, captureHash, fetchedAt: referenceTime, attempts: 1 },
        ],
      },
      expected: JSON.parse(
        JSON.stringify({ ...expected, adapterVersion }, (key, value) => {
          if (key === 'captureHash') return captureHash;
          if (key === 'runId' || key === 'lastConfirmedRunId') return runId;
          if (
            ['startedAt', 'finishedAt', 'firstSeenAt', 'lastSeenAt', 'lastConfirmedAt'].includes(
              key,
            )
          )
            return referenceTime;
          if (key === 'scope' || key === 'requestedScope') return scope;
          if (key === 'locator' && recipe.nativeId(value) === synthetic.sampleId)
            return synthetic.locator;
          return value;
        }),
      ),
    });
  }
  const diagnostics = seed.expected.diagnostics.filter((d) =>
    d.evidence.some((e) => recipe.nativeId(e.locator) === synthetic.sampleId),
  );
  const success = control(successId, synthetic.body, {
    ...seed.expected,
    diagnostics,
    partitions: [{ ...seed.expected.partitions[0]!, recordCount: 1, warnings: diagnostics }],
    observations: [
      {
        ...sample,
        eventUrl,
        facts,
        identity: { ...sample.identity, occurrenceKey, nativePerformanceId: synthetic.nativeId },
        id: SourceOccurrenceIdSchema.parse(
          `observation:${digest(canonical([sample.identity.sourceId, occurrenceKey]))}`,
        ),
        payloadHash: digest(canonical({ ...facts, eventUrl, detailUrl: null, ticketUrls: [] })),
      },
    ],
  });
  assert(failureSeed.expected.diagnostics[0]?.code === config.continuation);
  const adverse = control(
    failureId,
    synthetic.body.replace('</body>', '<a rel="next" href="?page=2">Next</a></body>'),
    failureSeed.expected,
  );
  const additions = [success, adverse];
  if (config.pauseCaseId) {
    const pause = publicCases.find(({ id }) => id === config.pauseCaseId);
    assert(pause?.expected.status === 'partial', 'Missing reviewed partial pause case');
    const { body } = pause.input.responses[0]!;
    const { at, token } = rootToken(body, root, false);
    additions.push(
      control(
        'synthetic-root-class-pause',
        body.slice(0, at) + `${token}-v2` + body.slice(at + token.length),
        pause.expected,
        pause.input.scope,
      ),
    );
  }
  // Slice to the reviewed prefix so a successor that adds public cases cannot
  // make imports of other plans depend on the successor's fixture bytes.
  const bytes = Buffer.from(JSON.stringify([...publicCases, ...additions], null, 2) + '\n');
  return {
    recipe,
    excerpt: `Synthetic programme root class: class="${root.token}-v2" on ${root.tag}${root.id ? `#${root.id}` : ''}. Recognize either the original ${root.token} token or one exact ${root.token}-vN token (N = 1–9999 without leading zeros) on that root only. Reject mixed root tokens. Preserve row selectors, inventory closure, identity, pagination and fact checks.`,
    publicFixture: { path, bytes, sha256: config.fixtureHash },
    controls: [
      ...(['held-out', 'previous-good'] as const).map((split) => ({
        ...publicCases.find(({ id }) => id === split)!,
        split,
        productionGroup: `public-${slug}-${split}`,
      })),
      ...additions.map((row) => ({
        ...row,
        split: 'changed-layout' as const,
        productionGroup: `synthetic-${slug}-root-class`,
      })),
    ].map((row) => ({ ...row, expected: { ...row.expected, adapterVersion } })),
    predecessorPromotionHash: config.predecessorPromotionHash,
    version: config.version,
  };
}

export const rootClassRepairs = [
  rootClassRepair({
    installed: zosch,
    bundleHash: 'b4a32465b84e7abdad38ad9faa69f07de5182144bf42d88586b5f101632da2aa',
    predecessorPromotionHash: 'ba220ab0e5f2c24ac700908215050e594cc3f363ca14e570651e28ecd2e47044',
    version: 'zosch-programme-v13',
    fixtureCount: 10,
    fixtureHash: '4ca620e02a512e95608b42dc88c0737c5bb90e80f7a9681b30e15f68648a0e83',
    root: { tag: 'div', id: 'eventAccordion', token: 'eventContainer' },
    failure: 'zosch-programme-missing',
    continuation: 'zosch-programme-continuation',
    pauseCaseId: 'pause-only',
    pageLocator: '#eventAccordion',
    nativeLocator: /^#(e\d{8})$/,
    synthetic: {
      body: '<html><body><div id="eventAccordion" class="eventContainer-v2 accordion"><div class="event accordion-item"><div class="subHeader" data-bs-target="#e20270213" aria-controls="e20270213"><span>Sa.</span><span>13.02.2027</span><span>20:00:00 Uhr</span></div><div class="title">Synthetic accordion concert</div><div id="e20270213" class="eventContent" data-bs-parent="#eventAccordion"></div></div></div></body></html>',
      sampleId: 'e20261209',
      nativeId: 'e20270213',
      locator: '#e20270213',
      date: '2027-02-13',
      rawDateText: 'Sa. 13.02.2027',
      title: 'Synthetic accordion concert',
    },
  }),
  rootClassRepair({
    installed: slaughterhouse,
    bundleHash: 'f93a815a58eeddbaa0813496dde8925fb5b4747b85475c88a23daa15e02aa3cf',
    predecessorPromotionHash: '4393efb4e9ce16181a96b839db9969c51410dcdbd1eb7211be48b58b475c6781',
    version: 'slaughterhouse-programme-v14',
    fixtureCount: 5,
    fixtureHash: '5fdd64ebd60527dad6319b4896542ee55fbedaab7743184706901cd52511c9bf',
    root: { tag: 'body', token: 'category-slaughterhouse' },
    failure: 'slaughterhouse-category',
    continuation: 'slaughterhouse-continuation',
    pageLocator: '#main/category-slaughterhouse:closed',
    nativeLocator: /^(post-\d+)$/,
    synthetic: {
      body: '<html><body class="archive category-slaughterhouse-v2"><main id="main"><article id="post-900031" class="category-slaughterhouse location-slaughterhouse"><h2 class="entry-title"><a href="https://kulturfabrik-moabit.de/synthetic-category-concert/">Synthetic category concert</a></h2><div class="kufa-event-card"><div class="kufa-event-cell"><span class="kufa-event-label">Datum:</span><span class="kufa-event-value">So., 14.02.27</span></div><div class="kufa-event-cell"><span class="kufa-event-label">Ort:</span><span class="kufa-event-value">Slaughterhouse</span></div><div class="kufa-event-cell"><span class="kufa-event-label">Zeit:</span><span class="kufa-event-value">22:00 Uhr</span></div></div></article></main></body></html>',
      sampleId: 'post-17489',
      nativeId: 'post-900031',
      locator: 'post-900031',
      date: '2027-02-14',
      rawDateText: 'So., 14.02.27',
      title: 'Synthetic category concert',
      eventUrl: 'https://kulturfabrik-moabit.de/synthetic-category-concert/',
    },
  }),
];
