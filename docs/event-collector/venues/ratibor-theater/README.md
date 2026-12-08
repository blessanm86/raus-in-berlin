# Ratibor Theater programme

The [German Spielplan](https://ratibortheater.de/spielplan) is the performance inventory for Ratibor Theater, Cuvrystraße 20a, Berlin. On 8 December 2026 one 188,028-byte HTML response listed 96 slots from 9 December 2026 through 7 May 2027. The English route listed the same date/time inventory. Shows is repertoire; the collector does not crawl it or add performances found only at the ticket seller.

Each row supplies the title and a full Berlin-local `datetime`, even when the visible date omits the year. If the attribute is absent, the collector uses the next valid occurrence of the visible day and month in the next 12 months, and drops the row if the published weekday disagrees. The row's show-toggle ID distinguishes same-day slots and survives ordering, title, and ticket-state changes. This is a slot key; there is no source-backed claim that it survives a change of start time.

The event link is the row's Billeto performance link when present, otherwise the linked Ratibor show or the Spielplan itself. The registered main theatre covers rows that do not state a room. The collector passes literal ticket notices to the shared status handling. It does not infer show language from the site locale.

One GET reads the whole closed schedule list. The source advertises no continuation, and an unresolved next link or missing inventory rejects collection. An intact list with every row outside the requested dates can confirm an empty result; a blank or truncated page cannot.
