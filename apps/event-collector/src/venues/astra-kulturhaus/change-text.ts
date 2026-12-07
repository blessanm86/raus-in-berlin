/** Mask only reviewed quoted tour billing. Quoted factual change/status claims remain semantic. */
export function billingText(text: string): string {
  return text.replace(
    /[„“"]([^„“"]{1,160})[“"](?:\s+Tour(?:\s+\d{4})?)?/gi,
    (whole: string, inner: string) =>
      /\bTOUR\b/i.test(whole) &&
      !/\b(?:VERLEGT|VERSCHOBEN|AUSVERKAUFT|SOLD\s*OUT|ABGESAGT|CANCELLED)\b/i.test(inner)
        ? ' '.repeat(whole.length)
        : whole,
  );
}
export function uncertainText(text: string, fullContext = false): boolean {
  const own = billingText(text).replace(
    /\b(?:ES WIRD )?KEINE TICKETS AN DER ABENDKASSE(?: GEBEN)?\b/gi,
    '',
  );
  const statusContext = fullContext
    ? own
    : own.split(/\b(?:SUPPORT:|SPECIAL GUESTS?:|LIVE:|DJ LINEUP:)/i)[0]!;
  return (
    /\b(?:NICHT|KEIN|KEINE|NOT|NEVER|FALLS|WENN|IF|WOULD|MAYBE|POSSIBLY)\b|WÜRDE|WÄRE/i.test(
      statusContext,
    ) ||
    /\b(?:NICHT|NOT|NEVER|FALLS|WENN|IF|WOULD|MAYBE)\s+(?:ABGESAGT|CANCELLED|CANCELED|AUSVERKAUFT|SOLD\s*OUT|VERLEGT|VERSCHOBEN)\b/i.test(
      own,
    )
  );
}
/** A finite tail grammar. This is not permission to ignore arbitrary prose after a notice. */
export function annotations(value: string): boolean {
  let rest = value;
  for (let i = 0; i < 20; i++) {
    rest = rest.replace(/^[.!?\s,:;/+|–—-]+/, '');
    if (!rest) return true;
    const patterns = [
      /^(?:(?:HOCH|RUNTER)?VERLEGT|VERSCHOBEN)\b/i,
      /^(?:AUSVERKAUFT|SOLD\s*OUT|ABGESAGT|CANCELLED|CANCELED)\b/i,
      /^(?:(?:ALLE|SÄMTLICHE)\s+)?(?:BEREITS\s+)?(?:GEKAUFTE[N]?|GEKAUFT|GELAUFTE)??\s*(?:KARTEN|TICKETS|TCKETS)\s+(?:BEHALTEN|BEHHALTEN|BEGHALTEN)\s+(?:NATÜRLICH\s+)?(?:IHRE|HRE)\s+GÜLTIGKEI(?:T|IT)(?:\s+FÜR DEN NACHHOLTERMIN\s*\(DATUM NOCH UNKLAR\))?/i,
      /^(?:(?:BEREITS\s+)?GEKAUFTE\s+)?TICKETS\s+KÖNNEN\s+(?:(?:AN|BEI) DEN JEWEILIGEN VVK-STELL(?:EN|N)|DORT WO SIE GEKAUFT WURDEN)\s+ZURÜCK\s*GEGEBEN WERDEN/i,
      /^(?:ODER|,? KÖNNEN ABER AUCH)\s+(?:KÖNNEN\s+)?(?:(?:BEI|AN) DEN JEWEILIGEN VVK-STELL(?:EN|N)|DORT WO SIE GEKAUFT WURDEN)\s+ZURÜCK\s*GEGEBEN WERDEN/i,
      /^AUFGRUND (?:DER\s+)?(?:GROSSEN|GROßEN|HOHEN|GROSSER|GROßER) NACHFRAGE/i,
      /^BEHALTEN IHRE GÜLTIGKEIT/i,
      /^TICKETS FÜR DAS KONZERT SIND WEITERHIN ERHÄLTLICH/i,
      /^(?:EINLASS \d{1,2}:\d{2} \/\/ BEGINN \d{1,2}:\d{2} PÜNKTLICH|NEUE EINLASS\/BEGINNZEITEN)/i,
      /^TICKETS VOM \d{1,2}\.\d{1,2}\.\d{4} GELTEN FÜR DEN \d{1,2}\.\d{1,2}\.\d{4}(?![\dA-Za-zä.])/i,
    ];
    const match = patterns.map((p) => p.exec(rest)).find(Boolean);
    if (match) {
      rest = rest.slice(match[0].length);
      continue;
    }
    // Explicit named artist/aftershow annotation; independent uncertainty is checked before this helper.
    if (
      /^(?:SUPPORT:|SPECIAL GUESTS?:|AFTERSHOWPARTY:|OFFICIAL AFTERSHOW PARTY @|JARED HART\s*\+)/i.test(
        rest,
      )
    )
      return true;
    return false;
  }
  return false;
}
