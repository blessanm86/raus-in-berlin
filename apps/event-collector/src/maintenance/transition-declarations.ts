/** Staged verbatim for the strict compiler and shown verbatim to the worker. */
export const TRANSITION_DECLARATIONS = `declare global {
  type TransitionJson = null | boolean | number | string | readonly TransitionJson[] |
    { readonly [key: string]: TransitionJson };
  type TransitionKind = 'page' | 'month' | 'detail';
  type TransitionScope = { readonly kind: 'all-published' } |
    { readonly kind: 'date-bounded'; readonly from: string | null; readonly to: string | null };
  type TransitionSource = Readonly<{
    schemaVersion: 1; id: string; adapterVersion: string;
    origin: 'venue-owned' | 'venue-delegated'; venuePageUrl: string; delegationUrl: string | null;
    allowedHosts: readonly string[]; entryUrls: readonly string[];
    servedVenueIds: readonly string[]; servedLocationIds: readonly string[];
    discovery: 'feed' | 'api' | 'html' | 'browser'; terminationRule: string;
    emptyResultRule: string; maxRequests: number; maxDurationMs: number;
  }>;
  type TransitionInput = Readonly<{
    state: TransitionJson;
    context: Readonly<{ source: TransitionSource; scope: TransitionScope;
      referenceTime: string; kind: TransitionKind }>;
    response: Readonly<{ url: string; status: number; contentType: string | null; body: string;
      /** Transport-recorded response completion; absent from older replay fixtures. */
      fetchedAt?: string;
      safePaginationHeaders?: Readonly<Record<string, string>> }>;
  }>;

  type TransitionHtmlNode = Readonly<{
    type: string; children?: readonly TransitionHtmlNode[]; attribs?: Readonly<Record<string, string>>;
    name?: string; data?: string;
  }>;
  type TransitionNodePredicate = (node: TransitionHtmlNode) => boolean;
  type TransitionHelpers = Readonly<{
    sha256(text: string): string;
    dateFromParts(day: string, month: string, year: string): string;
    germanMonths: readonly string[]; germanShortMonths: readonly string[];
    germanMonthNumber(month: string, abbreviated?: boolean): number;
    attr(node: TransitionHtmlNode, key: string): string | undefined;
    tag(node: TransitionHtmlNode, name: string): boolean;
    cls(node: TransitionHtmlNode, name: string): boolean;
    parseHtml(html: string): TransitionHtmlNode;
    parseHtmlBytes(body: Uint8Array): TransitionHtmlNode;
    findNodes(node: TransitionHtmlNode, test: TransitionNodePredicate,
      hidden?: TransitionNodePredicate): TransitionHtmlNode[];
    rawNodeText(node: TransitionHtmlNode): string;
    createHtmlReaders(policy: { hidden: TransitionNodePredicate; isBlock: TransitionNodePredicate;
      fail?: (code: string) => never }): {
      find(node: TransitionHtmlNode, test: TransitionNodePredicate, includeHidden?: boolean): TransitionHtmlNode[];
      one(node: TransitionHtmlNode, test: TransitionNodePredicate, code: string): TransitionHtmlNode;
      text(node: TransitionHtmlNode): string;
      clean(node: TransitionHtmlNode): string;
    };
    decodeEntities(text: string): string;
    cleanText(text: string): string;
    resolveBerlinCivilTime(date: string, time: string | null):
      { resolution: 'resolved'; instant: string; offset: string } |
      { resolution: 'date_only' | 'ambiguous' | 'nonexistent'; instant: null; offset: null };
  }>;

  type RowClock = { date: string; time: string | null; rawTimeText?: string | null };
  type RowSchedule = {
    show?: RowClock | null; doors?: RowClock | null; end?: RowClock | null;
    rawDateText?: string | null;
  };
  type RowNotice = {
    kind: 'cancellation' | 'postponement' | 'reschedule' | 'relocation' | 'other'; text: string;
    priorSchedule?: RowSchedule | null; priorLocationIds?: string[] | null;
    evidenceUrls?: string[];
    /** Location of an unrecognized badge in the one earlier programme entry capture cited in evidenceUrls. */
    programmeBadgeLocator?: string;
  };
  type RowFact = {
    title: string; locator: string; rawDateText?: string | null;
    corroboratingUrls?: string[];
    description?: string | null; availability?: 'available' | 'sold_out' | 'unknown' | null;
    kind?: 'performance' | 'notice' | null;
    lifecycle?: 'scheduled' | 'cancelled' | 'postponed' | 'rescheduled' | 'unknown' | null;
    sourceLabels?: { field: string; value: string }[] | null;
    notices?: RowNotice[] | null;
    show?: RowClock | null; doors?: RowClock | null; end?: RowClock | null;
    /** Date-only show with source clock evidence that could not be corroborated. */
    unusableShowTime?: true;
    room?: string | null; noticeText?: string | null; nativeId?: string | null;
    fallbackRoom?: string;
    eventUrl?: string | null; occurrenceUrl?: string | null; occurrenceKey?: string | null;
    detailUrl?: string | null;
    ticketUrls?: string[];
  };
  type TransitionPage = {
    rows: RowFact[];
    /** Capture locators for positively identified non-event blocks in the listing. */
    nonEventLocators?: string[];
    links: { url: string; kind: TransitionKind; representation: 'html' | 'json' | null;
      reason: string | null }[];
    /** Canonical UTC start of the identity-verified detail, not the fetch time. */
    detailStartedAt?: string;
    termination: 'source-end' | 'explicit-empty' | null;
    emptyEvidence: boolean; hydrationMatched: boolean; scopeProven: boolean;
    locationIds: string[]; evidenceLocator: string;
  };
  type TransitionResult = { state: TransitionJson; page: TransitionPage };
  type Transition = (input: TransitionInput, helpers: TransitionHelpers) =>
    TransitionResult | Promise<TransitionResult>;
}
`;

export const TRANSITION_COMPILE_CHECK = `import { transition } from './candidate.mjs';
const checked: Transition = transition;
void checked;
${TRANSITION_DECLARATIONS}`;

export const STRICT_ARTIFACT_COMPILER_OPTIONS = {
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noEmit: true,
  noResolve: true,
  types: [],
  lib: ['ES2023'],
  target: 'ES2023',
  module: 'NodeNext',
  moduleResolution: 'NodeNext',
  allowJs: true,
  checkJs: true,
  skipLibCheck: false,
};
