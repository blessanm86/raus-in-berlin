// Explicit exceptions only: short words are not automatically treated as acronyms.
const protectedWords = new Set([
  'LSD',
  'NSU',
  'FIVA',
  'DIY',
  'DJ',
  'MC',
  'AC',
  'DC',
  'UK',
  'US',
  'USA',
  'EU',
  'TV',
  'EP',
  'LP',
  'EDM',
  'LGBTQ',
  'LGBTQIA',
]);
/** Presentation only. Keep published mixed/lowercase stylings and source data intact. */
export function displayEventTitle(title: string): string {
  if (title !== title.toLocaleUpperCase('de') || title === title.toLocaleLowerCase('de'))
    return title;
  return title
    .toLocaleLowerCase('de')
    .replace(/\p{L}[\p{L}\p{N}]*(?:['’][\p{L}\p{N}]+)*/gu, (word) => {
      const upper = word.toLocaleUpperCase('de');
      return protectedWords.has(upper) ? upper : word[0]!.toLocaleUpperCase('de') + word.slice(1);
    });
}
