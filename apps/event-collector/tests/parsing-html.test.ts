import { describe, expect, it } from 'vitest';
import { attr, cls, createHtmlReaders, parseHtmlBytes, tag } from '../src/parsing/html.js';
import * as columbia from '../src/venues/columbiahalle/html.js';
import * as tempodrom from '../src/venues/tempodrom/html.js';
import * as comedy from '../src/venues/comedy-cafe-berlin/html.js';
import * as pfefferberg from '../src/venues/pfefferberg-theater/html.js';
import { structured } from '../src/venues/tempodrom/normalize.js';

const bytes = (html: string) => new TextEncoder().encode(html);

describe('shared DOM mechanics with explicit provider policy', () => {
  it.each([
    ['Columbiahalle', columbia],
    ['Tempodrom', tempodrom],
    ['Comedy Café', comedy],
  ] as const)(
    '%s keeps table/block boundaries, entities and inline strong text',
    (_name, reader) => {
      const doc = reader.document(
        bytes(
          '<article>A<strong>B</strong>C<br>D<table><tr><td>E</td><td>F &amp; G</td></tr></table><p>H</p></article>',
        ),
      );
      expect(reader.clean(doc)).toBe('ABC D E F & G H');
      expect(reader.find(doc, (n) => tag(n, 'td')).map(reader.clean)).toEqual(['E', 'F & G']);
    },
  );
  it('honors hidden ancestors, mixed-case ARIA, templates and class tokens', () => {
    const doc = columbia.document(
      bytes(
        '<main><div hidden><b>Hidden child</b></div><span aria-hidden="TrUe">ARIA</span><template><i>Template</i></template><script>Script</script><style>Style</style><noscript>Noscript</noscript><p style="visibility: hidden !important">CSS</p><span class="d-none">Class</span><a class="selected-extra selected" data-id="42">Visible</a></main>',
      ),
    );
    expect(columbia.clean(doc)).toBe('Visible');
    expect(columbia.find(doc, (n) => tag(n, 'b'))).toEqual([]);
    const link = columbia.one(doc, (n) => tag(n, 'a'), 'missing-link');
    expect(attr(link, 'data-id')).toBe('42');
    expect(attr(doc, 'data-id')).toBeUndefined();
    expect(cls(link, 'selected')).toBe(true);
    expect(cls(link, 'select')).toBe(false);
  });
  it('does not impose one CMS visibility or strong-separator policy on other providers', () => {
    const html = bytes(
      '<span class="w-condition-invisible">Webflow</span><span class="hide">WordPress</span><span class="hidden-md">Responsive</span>',
    );
    expect(columbia.clean(columbia.document(html))).toBe('WordPressResponsive');
    expect(pfefferberg.clean(pfefferberg.document(html))).toBe('WebflowResponsive');
    expect(pfefferberg.clean(pfefferberg.document(bytes('A<strong>B</strong>C')))).toBe('A B C');
  });
  it('retains provider cardinality failure code and original rejection identity', () => {
    const rejection = new Error('controlled failure');
    const reader = createHtmlReaders({
      hidden: () => false,
      isBlock: () => false,
      fail: (code) => {
        expect(code).toBe('exactly-one');
        throw rejection;
      },
    });
    for (const html of ['<p>None</p>', '<a>One</a><a>Two</a>']) {
      let thrown: unknown;
      try {
        reader.one(parseHtmlBytes(bytes(html)), (n) => tag(n, 'a'), 'exactly-one');
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(rejection);
    }
    const doc = parseHtmlBytes(bytes('<a>Only</a>'));
    expect(reader.clean(reader.one(doc, (n) => tag(n, 'a'), 'exactly-one'))).toBe('Only');
  });
  it('rejects malformed UTF-8 rather than replacing original bytes, and retains the original BOM policy', () => {
    expect(() => parseHtmlBytes(new Uint8Array([0xc3, 0x28]))).toThrow(TypeError);
    const doc = parseHtmlBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]));
    expect('children' in doc && 'data' in doc.children[0]! ? doc.children[0].data : null).toBe(
      '\uFEFFA',
    );
  });
  it('keeps selected raw JSON-LD traversal separate from visible text', () => {
    const doc = tempodrom.document(
      bytes(
        '<script type="application/ld+json">{"@type":"Event","name":"Selected","description":"Source","url":"https://www.tempodrom.de/event/selected/","startDate":"2027-01-01T20:00:00","endDate":"2027-01-01T22:00:00","eventStatus":"EventScheduled","location":{}}</script><p>Visible programme</p>',
      ),
    );
    expect(tempodrom.find(doc, (n) => tag(n, 'script'))).toEqual([]);
    expect(tempodrom.clean(doc)).toBe('Visible programme');
    expect(structured(doc).map((event) => event.name)).toEqual(['Selected']);
  });
});
