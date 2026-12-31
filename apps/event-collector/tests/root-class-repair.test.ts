import { existsSync, readFileSync } from 'node:fs';
import {
  ProviderResultSchema,
  SourceOutcomeSchema,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { expect, it, vi } from 'vitest';
import { activeRepairs } from '../acceptance/active-repair.js';
import { deriveIndependentRepairExpectation } from '../acceptance/independent-repair-expectation.js';
import { replayCases, ReplayOutcomeMismatch } from '../acceptance/venue-acceptance.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';
import {
  createGeneratedAdapter,
  generatedVenueRegistry,
} from '../dist/maintenance/venue-runtime.js';
import { generatedProviders } from '../src/generated-venues/index.js';

it.each([
  {
    slug: 'zosch',
    token: 'eventContainer',
    from: '2026-12-03',
    next: '2026-12-10',
    retained: ['e20261210'],
    expired: ['e20261209'],
  },
  {
    slug: 'slaughterhouse',
    token: 'category-slaughterhouse',
    from: '2026-10-16',
    next: '2026-10-23',
    retained: ['post-17489', 'post-17742'],
    expired: ['post-16380'],
  },
])(
  'proves a weekly root-token repair on installed $slug',
  async ({ slug, token, from, next, retained, expired }) => {
    const { recipe, controls, publicFixture, predecessorPromotionHash, version } =
      activeRepairs.find((plan) => plan.recipe.installed.bundle.slug === slug)!;
    const { bundle } = recipe.installed;
    const installation = generatedProviders.find(
      (entry) => entry.slug === slug && entry.version === bundle.version,
    );
    const catalog = JSON.parse(
      readFileSync(
        new URL(`../src/generated-venues/${slug}/catalog.json`, import.meta.url),
        'utf8',
      ),
    );
    expect(catalog.rows).toContainEqual(
      expect.objectContaining({ version: bundle.version, promotionHash: predecessorPromotionHash }),
    );
    expect((await installation!.load()).bundle).toEqual(bundle);
    expect(digest(canonical(bundle))).toBe(recipe.bundleHash);
    expect(bundle.registry.providers[0]!.fixturePaths).toContain(publicFixture.path);
    expect(digest(publicFixture.bytes)).toBe(publicFixture.sha256);
    const staged = JSON.parse(publicFixture.bytes.toString());
    const known = JSON.parse(
      readFileSync(new URL(`../${publicFixture.path}`, import.meta.url), 'utf8'),
    );
    const changes = controls.filter(({ split }) => split === 'changed-layout');
    expect(staged.slice(0, -changes.length)).toEqual(
      known.slice(0, staged.length - changes.length),
    );
    const pause = changes.find(({ id }) => id === 'synthetic-root-class-pause');
    if (slug === 'zosch') {
      expect(staged.length - changes.length).toBe(10);
      expect(pause?.expected).toMatchObject({
        status: 'partial',
        observations: [],
        diagnostics: expect.arrayContaining([
          expect.objectContaining({ code: 'zosch-programme-pause-unproven' }),
        ]),
      });
    }
    expect(staged.slice(-changes.length)).toMatchObject(
      changes.map(({ id, input, expected }) => ({ id, input, expected })),
    );
    expect(new Set(staged.map(({ id }: { id: string }) => id)).size).toBe(staged.length);

    const seed = controls.find(({ split }) => split === 'previous-good')!;
    const body = seed.input.responses[0]!.body;
    const renamed = body.replace(token, `${token}-v19`);
    const split = seed.input.scope;
    if (split.kind !== 'date-bounded') throw Error('Expected a date-bounded public seed');
    const oldScope = { ...split, from };
    const scope = { ...split, from: next };
    const observations = seed.expected.observations;
    expect(observations.map((row) => row.identity.nativePerformanceId)).toEqual(
      expect.arrayContaining([...expired, ...retained]),
    );
    const priorInventory = { body, scope: oldScope, observations };
    const project = (changed: string) =>
      recipe.corroborateInventory(priorInventory, { body: changed, scope });
    expect(project(renamed)).toEqual({ normalized: body, retainedNativeIds: new Set(retained) });
    for (const changed of [
      renamed.replace(`${token}-v19`, `${token}-v019`),
      renamed.replace(`${token}-v19`, `${token}-v10000`),
      renamed.replace(`${token}-v19`, `${token} ${token}-v19`),
      renamed.replace(`${token}-v19`, `${token}-v19 ${token}-v2`),
      renamed.replace('class=', 'class="ambiguous" class='),
      renamed.replace('</html>', ''),
      renamed.replace('</body>', '<a rel="next" href="?page=2">Next</a></body>'),
      renamed.replace(observations[0]!.facts.title, 'A different title'),
      renamed.replace(expired[0]!, 'expired-id-changed'),
      body,
    ]) {
      expect(changed).not.toBe(renamed);
      expect(() => project(changed)).toThrow();
    }
    // A class-like value in a different attribute must survive byte for byte.
    const decoy = (html: string) => html.replace('class=', `title='class="${token}-v19"' class=`);
    expect(
      recipe.corroborateInventory(
        { ...priorInventory, body: decoy(body) },
        { body: decoy(renamed), scope },
      ).normalized,
    ).toBe(decoy(body));
    expect(() =>
      recipe.corroborateInventory(priorInventory, {
        body: renamed,
        scope: { ...scope, to: '2026-12-31' },
      }),
    ).toThrow();
    if (!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')) return;

    function graph(html: string, current: boolean, template: SourceOutcome) {
      const requestScope = current ? scope : oldScope;
      const runId = `run:${slug}-root-token-${current ? 'failed' : 'prior'}`;
      const referenceTime = `${requestScope.from}T07:00:00.000Z`;
      const captureHash = digest(html);
      const input = {
        ...seed.input,
        scope: requestScope,
        runId,
        referenceTime,
        previous: null,
        responses: [
          {
            ...seed.input.responses[0]!,
            body: html,
            captureHash,
            fetchedAt: referenceTime,
            attempts: 1,
          },
        ],
      };
      const source = SourceOutcomeSchema.parse(
        JSON.parse(
          JSON.stringify(template, (key, value) => {
            if (key === 'runId' || key === 'lastConfirmedRunId') return runId;
            if (key === 'captureHash') return captureHash;
            if (key === 'adapterVersion')
              return recipe.installed.registry.sources[0]!.adapterVersion;
            if (key === 'scope' || key === 'requestedScope') return requestScope;
            if (
              ['startedAt', 'finishedAt', 'firstSeenAt', 'lastSeenAt', 'lastConfirmedAt'].includes(
                key,
              )
            )
              return referenceTime;
            if (
              template.status === 'partial' &&
              (key === 'code' || key === 'message') &&
              value === template.diagnostics[0]!.code
            )
              return recipe.failure;
            return value;
          }),
        ),
      );
      const accepted = source.status === 'success';
      const report = ProviderResultSchema.parse({
        schemaVersion: 1,
        providerId: bundle.providerId,
        runId,
        requestedScope: requestScope,
        startedAt: referenceTime,
        finishedAt: referenceTime,
        disposition: accepted ? 'accepted' : 'quarantined',
        health: accepted ? 'healthy' : 'degraded',
        acceptedPartitions: accepted
          ? [{ sourceId: source.sourceId, partitionId: source.partitions[0]!.id }]
          : [],
        reasons: accepted ? [] : source.diagnostics,
        sources: [source],
      });
      return { input, report, source };
    }

    const prior = graph(body, false, seed.expected);
    const failed = graph(renamed, true, changes[1]!.expected);
    const knownDiagnostic = (d: SourceOutcome['diagnostics'][number]) =>
      slug === 'slaughterhouse' || d.evidence.every((e) => e.locator === '#e20261210');
    const diagnostics = seed.expected.diagnostics.filter(knownDiagnostic);
    const recovered = graph(renamed, true, {
      ...seed.expected,
      diagnostics,
      observations: observations.filter((o) => !expired.includes(o.identity.nativePerformanceId!)),
      partitions: [
        { ...seed.expected.partitions[0]!, recordCount: retained.length, warnings: diagnostics },
      ],
    });
    await replayCases(
      recipe.installed,
      [prior, failed].map(({ input, source }, i) => ({
        id: `weekly-${i}`,
        input,
        expected: source,
      })),
    );
    await expect(deriveIndependentRepairExpectation(recipe, { prior, failed })).resolves.toEqual({
      status: 'derived',
      input: failed.input,
      expectedFailure: failed.source,
      expectation: {
        kind: 'value',
        value: {
          source: {
            ...recovered.source,
            adapterVersion: bundle.registry.sources[0]!.adapterVersion,
          },
          requests: [{ url: recipe.entry, kind: 'page', representation: 'html', reason: null }],
        },
      },
    });
    await expect(
      deriveIndependentRepairExpectation(recipe, {
        prior,
        failed: graph(
          renamed.replace(expired[0]!, 'expired-id-changed'),
          true,
          changes[1]!.expected,
        ),
      }),
    ).resolves.toEqual({ status: 'parked', reason: 'inventory' });

    // An isolated disposable successor accepts only the proved root token. The
    // incumbent must fail the positive control; removing continuation detection
    // must fail the adverse control even though the new root token is recognized.
    const code = bundle.parser.code.replace(
      `cls(node, '${token}')`,
      `(() => { const classes = (attr(node, 'class') ?? '').split(/[\\t\\n\\f\\r ]+/).filter((c) => c === '${token}' || c.startsWith('${token}-v')); const [root = ''] = classes; return classes.length === 1 && (root === '${token}' || /^${token}-v[1-9][0-9]{0,3}$/.test(root)); })()`,
    );
    expect(code).not.toBe(bundle.parser.code);
    const successor = (parser: string) => {
      const { registryVersion: _engineOnly, ...base } = bundle;
      const candidate = {
        ...base,
        version,
        parser: { ...base.parser, code: parser },
        registry: {
          ...base.registry,
          providers: base.registry.providers.map((p) => ({
            ...p,
            coverageContractVersion: version,
          })),
          sources: base.registry.sources.map((s) => ({ ...s, adapterVersion: version })),
        },
      };
      return {
        adapter: createGeneratedAdapter(candidate),
        registry: generatedVenueRegistry(candidate),
      };
    };
    const replayControl = ({ id, input, expected }: (typeof changes)[number]) => ({
      id,
      input,
      expected,
    });
    await expect(
      replayCases(recipe.installed, [replayControl(changes[0]!)]),
    ).rejects.toBeInstanceOf(ReplayOutcomeMismatch);
    await expect(replayCases(successor(code), staged)).resolves.toBe(staged.length);
    const weak = code.replace("(attr(node, 'rel') ?? '').split(/\\s+/).includes('next')", 'false');
    expect(weak).not.toBe(code);
    await expect(replayCases(successor(weak), [replayControl(changes[1]!)])).rejects.toBeInstanceOf(
      ReplayOutcomeMismatch,
    );
    if (pause) {
      const noPauseGuard = code.replace("title === 'Programm pausiert' && !anchor", 'false');
      expect(noPauseGuard).not.toBe(code);
      await expect(
        replayCases(successor(noPauseGuard), [replayControl(pause)]),
      ).rejects.toBeInstanceOf(ReplayOutcomeMismatch);
    }
  },
  120_000,
);

it('imports the other pinned plans after a successor installs its public fixture', async () => {
  const plan = activeRepairs.find((row) => row.recipe.installed.bundle.slug === 'zosch')!;
  vi.resetModules();
  vi.doMock('node:fs', async (original) => {
    const fs = await original<typeof import('node:fs')>();
    return {
      ...fs,
      readFileSync: (path: Parameters<typeof fs.readFileSync>[0], ...args: []) =>
        path instanceof URL && path.pathname.endsWith(plan.publicFixture.path)
          ? plan.publicFixture.bytes.toString()
          : fs.readFileSync(path, ...args),
    };
  });
  try {
    const successor = (await import('../acceptance/active-repair.js')).activeRepairs;
    expect(successor.map((row) => [row.version, digest(row.publicFixture.bytes)])).toEqual(
      activeRepairs.map((row) => [row.version, row.publicFixture.sha256]),
    );
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
});
