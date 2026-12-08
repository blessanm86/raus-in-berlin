# BühnenRausch programme

The [BühnenRausch Spielplan](https://buehnenrausch.de/spielplan/) embeds YesTicket organiser 466. The collector uses that organiser's [public programme](https://www.yesticket.org/events/de/buehnenrausch/), which publishes the same Berlin performances without the iframe's display limit or truncated titles.

On 8 December 2026 (Berlin), the widget with `entries=36` returned 36 event URLs. Requests with `entries=100` and `entries=1000` returned the same 63 URLs, including all 36 from the widget. The organiser's two lists (shows and workshops) and its linked [iCalendar feed](https://www.yesticket.org/ical/buehnenrausch.ics) each matched all 63, from 9 December 2026 to 22 May 2027. The 487,192-byte organiser response fits the existing 2 MiB cap; unlike the feed it includes the visible sold-out badge for the 20 December reading.

One GET reads the organiser page. The inline calendar supplies full titles, Berlin civil dates and separate start/end clocks, and a numeric event ID per occurrence. The public lists verify the event-link inventory and supply literal notices. The collector reads both types of event without inventing recurrences or adding listings from other organisers. It excludes explicitly different locations; when the venue or room is unstated, it uses the registered BühnenRausch location at Erich-Weinert-Straße 27. For a missing event link it uses the venue's Spielplan. An invalid claimed event link is not a fallback.

The collector stops at the complete, nonempty inline calendar and matching public lists without advertised continuation. A complete inventory can prove an empty requested date range; a blank or mismatched inventory or advertised next page cannot.
