#!/usr/bin/env python3
"""Reviewed, bounded official-feed baselines; no model or credential access."""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import html
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import ssl
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent
ALLOWED_HOSTS = {"heimathafen-neukoelln.de", "schokoladen-mitte.de", "www.schokoladen-mitte.de"}
MAX_BODY = 8 * 1024 * 1024
MAX_REQUESTS = 12


class Text(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in {"br", "p", "div", "li"}:
            self.parts.append(" ")

    def handle_endtag(self, tag):
        self.parts.append(" ")

    def handle_data(self, value):
        self.parts.append(value)


def text(value):
    parser = Text()
    parser.feed(str(value or ""))
    return " ".join("".join(parser.parts).split())


def normalized(value):
    return " ".join(unicodedata.normalize("NFKC", html.unescape(value or "")).casefold().split())


def allowed(url):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.hostname not in ALLOWED_HOSTS or parts.username or parts.password:
        raise ValueError("Only the allowlisted official HTTPS venue endpoints are permitted")


class OfficialRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        allowed(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class Fetcher:
    def __init__(self, output):
        self.output = output
        self.sources = []
        self.calls = 0
        self.opener = urllib.request.build_opener(
            OfficialRedirects(),
            urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile="/etc/ssl/cert.pem")),
        )

    def get(self, url, filename):
        allowed(url)
        self.calls += 1
        if self.calls > MAX_REQUESTS:
            raise RuntimeError("Official feed request ceiling reached")
        request = urllib.request.Request(url, headers={"User-Agent": "BerlinNights-FeedBenchmark/1.0", "Accept": "application/json"})
        with self.opener.open(request, timeout=30) as response:
            allowed(response.url)
            raw = response.read(MAX_BODY + 1)
            if len(raw) > MAX_BODY:
                raise RuntimeError("Official feed response exceeds byte ceiling")
            headers = {key.lower(): value for key, value in response.headers.items()}
            evidence = {"requested_url": url, "final_url": response.url, "http_status": response.status,
                        "sha256": hashlib.sha256(raw).hexdigest(), "bytes": len(raw),
                        "retrieved_at_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
                        "content_type": headers.get("content-type"), "date": headers.get("date"), "file": filename}
        (self.output / filename).write_bytes(raw)
        self.sources.append(evidence)
        return json.loads(raw), headers


def us_performance_date(value):
    value = str(value).strip().replace("a.m.", "AM").replace("p.m.", "PM")
    return dt.datetime.strptime(value, "%m/%d/%Y %I:%M %p")


def label_time(value, labels, before_labels=()):
    """Only explicit labeled times; ambiguous distinct candidates remain unknown."""
    clock = r"(\d{1,2})(?::(\d{2})|h)"
    hits = []
    if before_labels:
        pattern = clock + r"\s*(?:" + "|".join(before_labels) + r")\b"
        hits += re.findall(pattern, value, flags=re.I)
    # A mixed/unseparated convention can match the adjacent event's time.
    # Retain both orientations and decline extraction when they disagree.
    pattern = r"\b(?:" + "|".join(labels) + r")\s*(?:ab\s*)?" + clock
    hits += re.findall(pattern, value, flags=re.I)
    times = {f"{int(hour):02}:{int(minute or 0):02}" for hour, minute in hits
             if 0 <= int(hour) <= 23 and 0 <= int(minute or 0) <= 59}
    return next(iter(times)) if len(times) == 1 else None


def heimathafen(fetcher, start, end):
    base = "https://heimathafen-neukoelln.de/wp-json/wp/v2/events?per_page=100&page="
    records, headers = fetcher.get(base + "1", "heimathafen-page-1.json")
    pages, expected = int(headers["x-wp-totalpages"]), int(headers["x-wp-total"])
    if not 1 <= pages <= 10:
        raise RuntimeError("Unexpected WP pagination size; refusing unbounded collection")
    for page in range(2, pages + 1):
        part, current = fetcher.get(base + str(page), f"heimathafen-page-{page}.json")
        if int(current["x-wp-total"]) != expected or int(current["x-wp-totalpages"]) != pages:
            raise RuntimeError("WP collection changed during pagination; rerun before scoring")
        records.extend(part)
    if len(records) != expected or len({record["id"] for record in records}) != expected:
        raise RuntimeError("WP pagination is incomplete or contains duplicate posts")
    events, invalid = [], []
    for record in records:
        for index, performance in enumerate((record.get("acf") or {}).get("event_performances") or []):
            try:
                date = us_performance_date(performance.get("performance_date_time", ""))
            except ValueError:
                invalid.append({"post_id": record["id"], "performance_index": index,
                                "raw_date": performance.get("performance_date_time")})
                continue
            day = date.date().isoformat()
            if not start <= day <= end:
                continue
            description = text(performance.get("performance_description"))
            raw_status = text(performance.get("performance_status"))
            custom = text(performance.get("performance_custom_status_text"))
            status = {"ausverkauft": "sold_out", "abgesagt": "cancelled", "cancelled": "cancelled"}.get(raw_status)
            change_type, note = None, None
            if raw_status == "verlegt":
                change_type = "relocated" if re.search(r"\bin\s+(?:den|das|die)\b", description, re.I) else "relocated_or_rescheduled"
                note = description or custom or "Official performance status: verlegt"
            room_match = re.search(r"\((Saal|Studio)\b", description)
            room = room_match.group(1) if room_match else None
            events.append({"source_url": record["link"], "source_post_id": record["id"],
                           "source_performance_index": index, "title": text(record["title"]["rendered"]),
                           "date": day, "start_time": date.strftime("%H:%M"),
                           "doors_time": label_time(description, ["Einlass"], ["Einlass"]),
                           "room": room, "venue": "Heimathafen Neukölln", "status": status,
                           "change_type": change_type, "change_note": note,
                           "raw_status": raw_status, "custom_status_text": custom,
                           "raw_performance_description": description,
                           "ticket_url": performance.get("performance_ticket") or None})
    return events, {"post_records": len(records), "expected_post_records": expected, "pages": pages,
                    "invalid_performance_dates": invalid, "complete_published_collection": not invalid}


def schokoladen(fetcher, start, end):
    first, last = dt.date.fromisoformat(start).replace(day=1), dt.date.fromisoformat(end).replace(day=1)
    months = []
    while first <= last:
        months.append(first)
        first = (first.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    if len(months) > 2:
        raise ValueError("This benchmark baseline is bounded to two months")
    events, ids, received, duplicate_copies, ranges = [], {}, 0, 0, []
    for month in months:
        url = f"https://schokoladen-mitte.de/calendar?year={month.year}&month={month.month}"
        records, _ = fetcher.get(url, f"schokoladen-{month:%Y-%m}.json")
        received += len(records)
        ranges.append({"requested_month": month.strftime("%Y-%m"), "records": len(records),
                       "min_date": min((r.get("date", "") for r in records), default=None),
                       "max_date": max((r.get("date", "") for r in records), default=None)})
        for record in records:
            day = record.get("date", "")
            if not start <= day <= end:
                continue
            dt.date.fromisoformat(day)
            identity = (record["id"], day)
            if identity in ids:
                if ids[identity] != record:
                    raise RuntimeError("Conflicting Schokoladen feed records for one ID/date")
                duplicate_copies += 1
                continue
            ids[identity] = record
            title = text(record.get("title")); body = text(record.get("body")); footer = text(record.get("footer"))
            status = "cancelled" if re.search(r"\b(?:CANCELLED|ABGESAGT)\b", title, re.I) else None
            change_type, note = None, None
            move = re.search(r"\[?Verlegt\s+vom\s+[^\]]+", body, re.I)
            if move:
                change_type, note = "rescheduled_from", move.group(0).strip("[]")
            # Cancellation beats stale show-time snippets, but keep the notice in discovery.
            start_time = label_time(body + " " + footer, ["show", "beginn"], ["show", "beginn", "lesung", "konzert"]) if not status else None
            doors = label_time(body + " " + footer, ["doors?", "einlass"], ["doors?", "einlass"]) if not status else None
            events.append({"source_url": "https://www.schokoladen-mitte.de/#e" + day.replace("-", ""),
                           "source_feed_id": record["id"], "listing_anchor_id": "e" + day.replace("-", ""),
                           "title": title, "date": day, "start_time": start_time, "doors_time": doors,
                           "room": "Schokoladen", "venue": "Schokoladen", "status": status,
                           "change_type": change_type, "change_note": note,
                           "raw_body": record.get("body"), "raw_footer": record.get("footer"),
                           "time_provenance": "Explicit labelled body/footer text only; calendar has no dedicated time fields"})
    return events, {"months": [month.strftime("%Y-%m") for month in months], "received_records": received,
                    "response_date_ranges": ranges, "identical_duplicate_in_window_copies": duplicate_copies,
                    "query_behavior": "Month query does not bound observed responses; client-side window filtering and stable ID/date deduplication required",
                    "missing_fields_requiring_html": {
                        "start_time": [e["listing_anchor_id"] for e in events if e["start_time"] is None and e["status"] != "cancelled"],
                        "doors_time": [e["listing_anchor_id"] for e in events if e["doors_time"] is None and e["status"] != "cancelled"],
                    }, "limitation": "Dates/titles/IDs are structured; programme times are absent as dedicated fields and incompletely repeated in body text. Full HTML needed for reliable show/doors coverage."}


def compare(events, references, venue):
    key = (lambda e: (e["date"], normalized(e["title"]))) if venue == "schokoladen" else (
        lambda e: (e["source_url"].rstrip("/"), e["date"], e["start_time"]))
    actual, expected = {key(e): e for e in events}, {key(e): e for e in references}
    if len(actual) != len(events) or len(expected) != len(references):
        raise RuntimeError("Ambiguous occurrence comparison identity")
    shared = actual.keys() & expected.keys()
    differences = []
    for identity in sorted(shared):
        a, b = actual[identity], expected[identity]
        fields = {}
        for field in ["title", "start_time", "doors_time", "room", "status"]:
            reference_value = b.get(field)
            # Change notices have their own fields in this normalized feed contract.
            if field == "status" and reference_value in {"relocated", "rescheduled", "relocated_or_rescheduled"}:
                reference_value = None
            if (normalized(a.get(field)) if field == "title" else a.get(field)) != (normalized(reference_value) if field == "title" else reference_value):
                fields[field] = {"feed": a.get(field), "reference": reference_value}
        if fields:
            differences.append({"identity": list(identity), "fields": fields})
    return {"reference_occurrences": len(expected), "feed_occurrences": len(actual), "matched": len(shared),
            "missing": [list(k) for k in sorted(expected.keys() - actual.keys())],
            "extra": [list(k) for k in sorted(actual.keys() - expected.keys())], "field_differences": differences}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "feed-baselines")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    reference_path = ROOT / "reference-events.json"
    raw_reference = reference_path.read_bytes()
    reference = json.loads(raw_reference)
    start, end = reference["window"]["start"], reference["window"]["end"]
    fetcher = Fetcher(args.output)
    summary = {"window": reference["window"], "reference_sha256": hashlib.sha256(raw_reference).hexdigest(),
               "method": "Reviewed direct official-feed parsing; no inference, model calls or credential access", "venues": {}}
    adjudicated_path = ROOT / "reference-events-adjudicated.json"
    adjudicated = json.loads(adjudicated_path.read_bytes()) if adjudicated_path.exists() else None
    if adjudicated:
        summary["adjudicated_reference_sha256"] = hashlib.sha256(adjudicated_path.read_bytes()).hexdigest()
    for venue, collector in [("heimathafen", heimathafen), ("schokoladen", schokoladen)]:
        events, metadata = collector(fetcher, start, end)
        events.sort(key=lambda e: (e["date"], e["start_time"] or "", e["title"]))
        (args.output / f"{venue}-events.json").write_text(json.dumps(events, ensure_ascii=False, indent=2) + "\n")
        summary["venues"][venue] = {**metadata, "comparison": compare(events, reference["venues"][venue]["events"], venue)}
        if adjudicated:
            summary["venues"][venue]["adjudicated_comparison"] = compare(events, adjudicated["venues"][venue]["events"], venue)
    summary["sources"] = fetcher.sources
    summary["requests"] = fetcher.calls
    (args.output / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({key: {field: value["comparison"][field] for field in
                           ["reference_occurrences", "feed_occurrences", "matched"]} |
                          {"field_difference_occurrences": len(value["comparison"]["field_differences"])}
                      for key, value in summary["venues"].items()}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
