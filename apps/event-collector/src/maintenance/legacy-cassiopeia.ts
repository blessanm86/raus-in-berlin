import type { SourceOutcome } from '@raus-in-berlin/events';
import { attr, cls, findNodes, parseHtmlBytes, tag, type HtmlNode } from '../parsing/html.js';
import {
  isRedirectStatus,
  SourceError,
  SourceTransport,
  type SourceBudget,
  type SourceOptions,
} from '../sources/transport.js';
import { hosts } from '../venues/cassiopeia/definition.js';

const isDetail = (url: URL) => /^\/event\/[^/]+\/?$/.test(url.pathname);

// These checks belong to the host. Venue parser changes cannot grant guest routes.
const allowedUrl = (url: URL) =>
  ['http:', 'https:'].includes(url.protocol) &&
  hosts.includes(url.hostname) &&
  !url.port &&
  !url.username &&
  !url.password &&
  !url.href.includes('#') &&
  ![...url.searchParams.keys()].some((key) =>
    /^(token|access_token|api.?key|authorization|password|secret|signature)$/i.test(key),
  );

const findVisible = (root: HtmlNode, test: (node: HtmlNode) => boolean) =>
  findNodes(
    root,
    test,
    (node) =>
      ['script', 'style', 'template', 'noscript'].some((name) => tag(node, name)) ||
      attr(node, 'hidden') !== undefined ||
      attr(node, 'aria-hidden')?.toLowerCase() === 'true' ||
      cls(node, 'w-condition-invisible') ||
      cls(node, 'd-none') ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(
        attr(node, 'style') ?? '',
      ),
  );

/** Authorize routes from the requested calendar's own visible collection, never the guest. */
export function cassiopeiaRoutes(entry: string) {
  const root = new URL(entry);
  const routes = new Set([entry]);
  return {
    allows(url: URL, requested = url) {
      if (!routes.has(requested.href) || !allowedUrl(url)) return false;
      // The adapter permits a detail's canonical spelling on the other registered host.
      return (
        url.href === requested.href ||
        (isDetail(requested) &&
          url.pathname === requested.pathname &&
          url.search === requested.search)
      );
    },
    visit(url: URL, body: Uint8Array) {
      if (url.origin !== root.origin || url.pathname !== root.pathname) return;
      const collections = findVisible(
        parseHtmlBytes(body),
        (node) => cls(node, 'event-list-wrapper') && cls(node, 'w-dyn-list'),
      );
      if (collections.length !== 1) return;
      const collection = collections[0]!;
      const learn = (href: string | undefined, matches: (candidate: URL) => boolean) => {
        const candidate = href?.trim() && URL.parse(href, url.href);
        if (candidate && allowedUrl(candidate) && matches(candidate)) routes.add(candidate.href);
      };
      const [currentKey, currentPage] = [...url.searchParams][0] ?? [null, '1'];
      const next = findVisible(
        collection,
        (node) => tag(node, 'a') && cls(node, 'w-pagination-next'),
      );
      if (next.length === 1)
        learn(
          attr(next[0]!, 'href'),
          (candidate) =>
            candidate.origin === root.origin &&
            candidate.pathname === root.pathname &&
            candidate.searchParams.size === 1 &&
            [...candidate.searchParams].every(
              ([key, page]) =>
                /^[A-Za-z0-9]+_page$/.test(key) &&
                (!currentKey || key === currentKey) &&
                Number(page) === Number(currentPage) + 1 &&
                /^\d+$/.test(page),
            ),
        );
      for (const row of findVisible(collection, (node) => cls(node, 'event-item'))) {
        const links = findVisible(row, (node) => tag(node, 'a') && cls(node, 'event-wrapper'));
        if (links.length === 1) learn(attr(links[0]!, 'href'), isDetail);
      }
    },
    complete(visited: ReadonlySet<string>) {
      return [...routes].every((url) => visited.has(url));
    },
  };
}

export type CassiopeiaFixture = Required<Pick<SourceOptions, 'fetch'>> &
  Pick<SourceOptions, 'now' | 'sleep' | 'recordedCaptureTime'>;

/** Use the native transport unchanged. Refuse a disallowed Location before it can use another attempt. */
export function createCassiopeiaTransport(runId: string, fixture: CassiopeiaFixture) {
  // The broker awaits each GET before granting the next turn.
  let active: ((url: URL) => boolean) | undefined;
  const transport = new SourceTransport({
    ...fixture,
    runId,
    allowedHosts: hosts,
    async fetch(input, init) {
      const allows = active;
      const url = new URL(String(input));
      if (!allows?.(url)) throw new SourceError('policy', 'Request outside source routes');
      const response = await fixture.fetch(input, init);
      const location = isRedirectStatus(response.status) && response.headers.get('location');
      const next = location && URL.parse(location, url.href);
      if (next && !allows(next)) {
        void response.body?.cancel().catch(() => {});
        throw new SourceError('policy', 'Redirect outside source routes');
      }
      return response;
    },
  });
  return {
    async get(
      target: URL,
      signal: AbortSignal,
      budget: SourceBudget,
      routes: ReturnType<typeof cassiopeiaRoutes>,
    ) {
      active = (url) => routes.allows(url, target);
      try {
        return await transport.get(target.href, signal, budget);
      } finally {
        active = undefined;
      }
    },
  };
}

/** Normalization can change an occurrence key without changing the native slot. */
export function cassiopeiaNoticeLoss(before: SourceOutcome, after: SourceOutcome) {
  const detailUrls = (row: SourceOutcome['observations'][number]) =>
    [row.eventUrl, row.detailUrl, ...row.evidence.map((e) => e.url)].filter(
      (url): url is string => url !== null && new URL(url).pathname.startsWith('/event/'),
    );
  const day = (row: SourceOutcome['observations'][number]) =>
    row.facts.schedule.show?.localDate ??
    row.facts.notices.find((notice) => notice.priorSchedule?.show)?.priorSchedule?.show?.localDate;
  const current = after.observations.map((row) => ({ row, day: day(row), urls: detailUrls(row) }));
  return before.observations.some((row) => {
    if (!row.facts.notices.length) return false;
    const urls = new Set(detailUrls(row));
    const sameSlot = current.find(
      (candidate) => candidate.day === day(row) && candidate.urls.some((url) => urls.has(url)),
    );
    return (
      sameSlot &&
      row.facts.notices.some(
        (notice) => !sameSlot.row.facts.notices.some((n) => n.kind === notice.kind),
      )
    );
  });
}
