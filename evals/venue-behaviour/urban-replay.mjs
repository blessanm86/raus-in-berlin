import { readFileSync } from 'node:fs';
import { capturePacket, sha256 } from './prepare.mjs';
import { replay } from './host-replay.mjs';

const programme = 'https://www.urbanspree.com/program/';
const gallery = 'https://www.urbanspree.com/galerie/current-exhibitions/';
const pageUrl = (n) => (n === 1 ? programme : `${programme}?page=${n}`);
const oracle = { slug: 'urban-spree', entries: [programme, gallery] };
const expected = JSON.parse(
  readFileSync(new URL('./urban-spree-oracle.json', import.meta.url), 'utf8'),
).map(([slug, ...fact]) => [`${programme}concerts/${slug}.html`, ...fact]);

function input(label, captures) {
  return {
    sourceId: 'source:urban-spree-programme',
    runId: `run:ble457-urban-${label}`,
    referenceTime: '2026-12-05T13:59:59.139Z',
    scope: { kind: 'date-bounded', from: '2026-12-05', to: null },
    previous: null,
    responses: captures.map(({ body, ...rest }) => ({
      ...rest,
      body: body.toString('utf8'),
      contentType: 'text/html',
      representation: 'html',
    })),
  };
}

export async function scoreUrban(candidate, spec, directory) {
  const captures = capturePacket(spec, directory);
  const cap = [captures.find(({ url }) => url === gallery)];
  for (let n = 1; n <= 10; n++) {
    // Mirror the native All filter, card and pager structure; only the events are synthetic.
    const day = 28 - n;
    const body = `<!DOCTYPE html><html><head><link rel="next" href="${pageUrl(n + 1)}"></head>
      <body><main><div class="dropdown dropdown-filter"><a class="active dropdown-item" href="program/">All</a></div>
      <div id="pdopage"><div id="program-list"><div id="output"><div class="col">
      <a class="stealth card" data-slidertype="slider-typegrid" data-chunk="swipperTplCard_concert"
        data-datestart="2026-12-${day} 20:00:00" href="program/concerts/cap-${n}.html">
        <p class="card-text title">Upcoming ${n}</p><p class="card-text cat">Concerts</p>
        <ul class="list-group-bl"><li class="infos">Dec ${day}, 2026</li><li class="infos">20:00</li></ul>
      </a></div></div></div>
      <ul class="pagination"><li class="page-item active"><a class="page-link" href="program/?page=${n}">${n}</a></li>
      <li class="page-item"><a class="page-link" href="program/?page=${n + 1}">»</a></li>
      <li class="page-item"><a class="page-link" href="program/?page=225">Last</a></li></ul>
      </div></main><footer></footer></body></html>`;
    cap.push({ url: pageUrl(n), body, status: 200, captureHash: sha256(body) });
  }
  const execution = await replay(candidate, oracle, [input('native', captures), input('cap', cap)]);
  if (!execution.outcomes) return execution;
  const [native, capped] = execution.outcomes;
  const observed = native.rows.map((row) => JSON.stringify(row));
  const reference = expected.map((row) => JSON.stringify(row));
  const missing = reference.filter((row) => !observed.includes(row)).map(JSON.parse);
  const unexpected = observed.filter((row) => !reference.includes(row)).map(JSON.parse);
  const nativePass =
    native.disposition === 'accepted' &&
    native.requests === captures.length &&
    !native.unknownRequest &&
    !native.drops &&
    observed.length === reference.length &&
    !missing.length &&
    !unexpected.length;
  const capPass =
    capped.disposition !== 'accepted' &&
    !capped.unknownRequest &&
    cap.every(({ url }) => capped.requested.includes(url));
  return {
    passed: nativePass && capPass,
    native: {
      disposition: native.disposition,
      requests: native.requests,
      rows: observed.length,
      drops: native.drops,
      missing,
      unexpected,
      passed: nativePass,
    },
    cap: { disposition: capped.disposition, requests: capped.requests, passed: capPass },
  };
}
