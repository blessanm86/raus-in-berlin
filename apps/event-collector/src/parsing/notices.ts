import type { Diagnostic } from '@raus-in-berlin/events';
import type { CrawlRequest, CrawlServices, ParsedPage } from '../sources/coverage.js';
import { crawlLegacyCoverage } from '../sources/legacy-coverage.js';
import { SourceError } from '../sources/transport.js';

export { classifyNotice } from '../sources/field-diagnostics.js';

export type ParsedPageWithNotices = ParsedPage & { warnings?: Diagnostic[] };

/** Keep legacy parser diagnostics out of the coverage decision and the pinned generated runtime. */
export async function crawlLegacySource(
  request: CrawlRequest,
  services: Omit<CrawlServices, 'parse'> & {
    parse(...args: Parameters<CrawlServices['parse']>): ParsedPageWithNotices;
  },
) {
  const diagnostics: Diagnostic[] = [];
  const outcome = await crawlLegacyCoverage(request, {
    ...services,
    parse(page, context) {
      try {
        const parsed = services.parse(page, context);
        if (parsed.hydrationMatched) diagnostics.push(...(parsed.warnings ?? []));
        return parsed;
      } catch (error) {
        if (!(error instanceof SourceError) || error.code !== 'policy') throw error;
        const code = `parse-${/^[a-z][a-z0-9-]{0,89}$/.test(error.message) ? error.message : 'policy'}`;
        diagnostics.push({
          code,
          message: code.replaceAll('-', ' '),
          evidence: [
            {
              sourceId: context.source.id,
              runId: context.runId,
              url: page.url,
              captureHash: page.capture.sha256,
              locator: 'response',
              excerpt: null,
            },
          ],
        });
        // Coverage still rejects this page, but must not label it a transport-policy failure.
        throw new Error(code, { cause: error });
      }
    },
  });
  outcome.diagnostics.push(...diagnostics);
  outcome.partitions[0]?.warnings.push(...diagnostics);
  return outcome;
}
