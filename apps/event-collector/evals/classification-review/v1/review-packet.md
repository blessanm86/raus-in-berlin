# Human classification spot-check — pending review

This is a historical review packet, not fresh blind held-out evaluation. All 120 archived inputs/AI proposals and pilot answers were previously exposed. Original production groups and 36 development/84 exposed-test memberships remain unchanged. No human approval, new thresholds, settings approval, paid canary or production model acceptance has been supplied.

Review 71 selected productions: all known primary mismatches across development/test, all archived held-out error cases, protocol failures including repeats, explicit ambiguous boundaries and a seed-41 stratified sample. All source captures and pilot result artifacts are hash-bound in manifest.json. Read only the supplied title/labels/description for a label decision; source URL/raw capture is provenance, not permission to add hidden context.

## Review procedure

1. Review the supplied text independently before expanding the old AI proposal/pilot answer. A positive tag needs a normalized literal excerpt from one supplied field. Empty/abstained heads mean insufficient supported evidence, not that the event has no real genre.
2. In review-template.json explicitly supply {"kind":"human","name":"…"} as reviewer and an ISO timestamp. For each selected ID choose confirm/correct/dispute, provide a reason, and supply the complete tags/unknownHeads/evidence reference for confirm or correct. Dispute keeps reference:null and blocks completion.
3. Confirm must exactly retain the proposal, including evidence; correct must explicitly change it. Never edit archived gold or the frozen baseline. Apply via cli.mjs to a fresh versioned derivative with parent hash. Pending rows and disputes remain visible; no acceptance artifact is generated.
4. The new simplified contract has no probability threshold. Separately approve development quality criteria BEFORE any new held-out run, obtain a genuinely unexposed production-group-disjoint set, choose exact settings, and authorize/review a separately budgeted paid canary. None is granted by completing this packet.

## Boundary questions

- **humour-vs-stage:** Does the supplied text advertise comedy, humorous theatre/improv, or both? A stage alone never adds theatre.
- **subject-reputation-band-name:** Is a style actually performed here, or merely a book subject, artist reputation, instrument, comparison or band name?
- **advertised-mixed-programme:** Which acts are explicitly advertised in this event? Preserve mixed types only for actual mixed programmes.
- **party-and-other:** Do sparse party labels establish DJs/dancing? Is this an established other event, a specific type, or insufficient evidence?
- **operational-compounds:** Apply broad operational mappings explicitly: indie+rock/pop, post-punk without automatic rock, metalcore dual tags, ambient/new-wave boundaries. Do not invent a genre from generic music/instruments.

Operational rubric: [archived dataset notes](../../../../../agent-research/benchmark/classification/dataset-notes.md). Keep all supported mapped genres; no genre from performer fame, a book subject, band name, biography, comparison, instrumentation, generic music/party/live, decade, acoustic or singer-songwriter alone. Other is exclusive; multiple event types need actual mixed programme evidence. Historical AI-reviewed rubric is not independent human approval.

Legacy probability thresholds, reproduction only: {"rules":{"event_types":0.99,"music_genres":0.99},"jev":{"event_types":0.5,"music_genres":0.5},"sonnet":{"event_types":0.6,"music_genres":0.6}}. They belong to the old probability-distribution pilot, NEVER the new evidence/abstention contract.

## Index

- [cassiopeia-0 — Queer & Friends Party #5](#cassiopeia-0)
- [cassiopeia-1 — GRANDMAS HOUSE](#cassiopeia-1)
- [cassiopeia-2 — Quizcarraldo Kneipenquiz](#cassiopeia-2)
- [cassiopeia-3 — Super Tuesday](#cassiopeia-3)
- [cassiopeia-4 — KHEMMIS](#cassiopeia-4)
- [cassiopeia-5 — Acres](#cassiopeia-5)
- [cassiopeia-7 — FOREVER YOUNG PARTY](#cassiopeia-7)
- [heimathafen-29294 — CHOIR! CHOIR! CHOIR!](#heimathafen-29294)
- [heimathafen-29311 — ALEX SERRA & TOTIDUB WITH THE SPACE CREW](#heimathafen-29311)
- [heimathafen-29525 — SINA BATHAIE](#heimathafen-29525)
- [heimathafen-29539 — AUFRECHT IN DIE SCHRÄGLAGE](#heimathafen-29539)
- [heimathafen-29581 — DOTA MIT STREICHQUARTETT](#heimathafen-29581)
- [heimathafen-29602 — DRANGSAL](#heimathafen-29602)
- [heimathafen-29664 — MARCEL HOPP](#heimathafen-29664)
- [heimathafen-29675 — KAE TEMPEST](#heimathafen-29675)
- [heimathafen-29935 — KACK- UND SACHGESCHICHTEN](#heimathafen-29935)
- [heimathafen-29997 — VALERIO LUNDINI](#heimathafen-29997)
- [heimathafen-30037 — BERLIN NEW STAND-UP AWARD](#heimathafen-30037)
- [heimathafen-30056 — HIP HOP LEBT](#heimathafen-30056)
- [heimathafen-30136 — HAMED ABDEL-SAMAD & CONSTANTIN SCHREIBER IM GESPRÄCH](#heimathafen-30136)
- [heimathafen-30152 — FOTZENSCHLEIMPOWER GEGEN RAUBTIER- KAPUTTALISMUS](#heimathafen-30152)
- [heimathafen-30235 — DER GOTT DES GEMETZELS](#heimathafen-30235)
- [heimathafen-30262 — VICTOR PATRASCAN](#heimathafen-30262)
- [heimathafen-30272 — MICHAEL KOCH](#heimathafen-30272)
- [heimathafen-30335 — JAMIE BAUM QUARTET, ANKE HELFRICH TRIO & JUDITH OWEN SEPTETT](#heimathafen-30335)
- [heimathafen-30373 — HEROES](#heimathafen-30373)
- [heimathafen-30387 — TOXISCHE POMMES](#heimathafen-30387)
- [heimathafen-30396 — LAURA MISCH](#heimathafen-30396)
- [heimathafen-30454 — ELDER ISLAND](#heimathafen-30454)
- [heimathafen-30512 — GOLDIE BOUTILIER](#heimathafen-30512)
- [heimathafen-30522 — SILVI CARLSSON](#heimathafen-30522)
- [heimathafen-30572 — EAST FOREST](#heimathafen-30572)
- [heimathafen-30603 — TATTY MACLEOD](#heimathafen-30603)
- [heimathafen-30651 — SOPHIA FRITZ & DANIEL SCHREIBER](#heimathafen-30651)
- [heimathafen-30674 — DIE RIXDORFER PERLEN](#heimathafen-30674)
- [heimathafen-30756 — ŞEYDA KURT & MARIA POPOV](#heimathafen-30756)
- [heimathafen-30772 — RAZORLIGHT](#heimathafen-30772)
- [heimathafen-30834 — PATRICK SNOW](#heimathafen-30834)
- [heimathafen-30843 — ALEXANDRA STANIĆ](#heimathafen-30843)
- [heimathafen-30893 — CAROLIN EMCKE](#heimathafen-30893)
- [heimathafen-30905 — BENJAMIN STEER](#heimathafen-30905)
- [heimathafen-30946 — MICKY OVERMAN](#heimathafen-30946)
- [heimathafen-30969 — PATRICK SPICER](#heimathafen-30969)
- [heimathafen-31024 — BAC](#heimathafen-31024)
- [heimathafen-31151 — AUF TAKT! DAS PODCAST-KONZERT](#heimathafen-31151)
- [heimathafen-31301 — JEAN-MICHEL BLAIS](#heimathafen-31301)
- [heimathafen-31375 — FLORENCE ROAD](#heimathafen-31375)
- [kesselhaus-104 — Halloween in der Kulturbrauerei](#kesselhaus-104)
- [kesselhaus-108 — Most Wanted: Music](#kesselhaus-108)
- [kesselhaus-11 — Ellen Noir](#kesselhaus-11)
- [kesselhaus-140 — Township Rebellion](#kesselhaus-140)
- [kesselhaus-160 — TMBM](#kesselhaus-160)
- [kesselhaus-2 — Robert Gläser Power Trio](#kesselhaus-2)
- [kesselhaus-34 — Nobel-Popel: "Zebrastreifen"](#kesselhaus-34)
- [kesselhaus-36 — SPOTLIGHTS: Die STREET COLLEGE Gala](#kesselhaus-36)
- [kesselhaus-4 — 90er & 2000er Live](#kesselhaus-4)
- [kesselhaus-46 — Die Improvisionäre](#kesselhaus-46)
- [kesselhaus-63 — GrooveJet 003 – Next Flight](#kesselhaus-63)
- [kesselhaus-75 — Till Reiners' Happy Hour](#kesselhaus-75)
- [kesselhaus-78 — OkSoberfest – Das alkoholfreie Festival in Berlin](#kesselhaus-78)
- [kesselhaus-86 — Kream](#kesselhaus-86)
- [schokoladen-7882 — Pyro One (Hip Hop, Berlin - Rec-Release-Show) + KET (Hip Hop, Köln)](#schokoladen-7882)
- [schokoladen-7898 — I Love You Honey Bunny (indie-rock, cz) + ILA (alternative/indie, be)](#schokoladen-7898)
- [schokoladen-7939 — THANK (Noise-Rock, Leeds) + LVFT (Noise-Rock/Post-Punk, Bln)](#schokoladen-7939)
- [schokoladen-7955 — Versacer (indie-pop, bln) & Apollo Online (indie/pop)](#schokoladen-7955)
- [schokoladen-7971 — Edging (post-punk, chicago) + Jazz (post-punk, halle)](#schokoladen-7971)
- [schokoladen-7998 — Shaki Tavi (exp indie-rock/shoegaze, us)](#schokoladen-7998)
- [schokoladen-8004 — "Negativ-dekadente" Jugendkulturen der DDR in Fanzines](#schokoladen-8004)
- [schokoladen-8016 — Marcel (noisy Pot-Pourri/Post-Punk from Brussel) + Jetzt werd ich dumm (noisy Post-HC/Instrumental, Berlin)](#schokoladen-8016)
- [schokoladen-8037 — Los Sara Fontán (post rock, experimental; Calonge) + Franna (experimental song; Berlin)](#schokoladen-8037)
- [schokoladen-8038 — FLIGHTMODE w/ KWASI, JUSS MILLS & WILDFLOWERS live](#schokoladen-8038)

<a id="cassiopeia-0"></a>
## cassiopeia-0 — Queer & Friends Party #5

Group: `cassiopeia:queer-friends-party-5`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:sonnet:event_types; rubric-boundary:advertised-mixed-programme.

Provenance: [official event](https://www.cassiopeia-berlin.de/event/queer-friends-party-5-111629647); saved `agent-research/benchmark/live/snapshots/cassiopeia.html`, SHA-256 `ca5272b0637afe2c6a5dca73ccd66af681d3cbaab5ff48fd8ff4fccf3b2fa387`; normalized input SHA-256 `6fb58222bbbbab42a2f486c66ed85e7d8dca054d9416ce82f15780587415f904`.

### Supplied classification input

```json
{
  "title": "Queer & Friends Party #5",
  "description": "",
  "sourceLabels": [
    "Party",
    "Drag. Pop. Retro. Karaoke. Live-Acts"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "club_night",
      "theatre_performance"
    ],
    "musicGenres": [
      "pop"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "club_night",
      "excerpt": "Party"
    },
    {
      "head": "eventTypes",
      "tag": "theatre_performance",
      "excerpt": "Drag. Pop. Retro. Karaoke. Live-Acts"
    },
    {
      "head": "musicGenres",
      "tag": "pop",
      "excerpt": "Drag. Pop. Retro. Karaoke. Live-Acts"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=["club_night"]; extra=[]; missing=["theatre_performance"]. Artifact: `agent-research/benchmark/classification/results/rules/cassiopeia-0/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=["concert"]; extra=["concert"]; missing=["club_night","theatre_performance"]. Artifact: `agent-research/benchmark/classification/results/jev/cassiopeia-0/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=["club_night"]; extra=[]; missing=["theatre_performance"]. Artifact: `agent-research/benchmark/classification/results/sonnet/cassiopeia-0/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="cassiopeia-1"></a>
## cassiopeia-1 — GRANDMAS HOUSE

Group: `cassiopeia:grandmas-house`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:music_genres; stratified-sample:venue:cassiopeia.

Provenance: [official event](https://www.cassiopeia-berlin.de/event/grandmas-house-111693399); saved `agent-research/benchmark/live/snapshots/cassiopeia.html`, SHA-256 `ca5272b0637afe2c6a5dca73ccd66af681d3cbaab5ff48fd8ff4fccf3b2fa387`; normalized input SHA-256 `5cd7e4c8d738bca0fe962fed0f1786160d605287f6cddd204aecbdc2820cdafc`.

### Supplied classification input

```json
{
  "title": "GRANDMAS HOUSE",
  "description": "",
  "sourceLabels": [
    "Konzert",
    "post-punk / grunge rock"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "rock",
      "indie_alternative",
      "punk_hardcore"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Konzert"
    },
    {
      "head": "musicGenres",
      "tag": "rock",
      "excerpt": "post-punk / grunge rock"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "post-punk / grunge rock"
    },
    {
      "head": "musicGenres",
      "tag": "punk_hardcore",
      "excerpt": "post-punk / grunge rock"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["rock","indie_alternative","electronic","punk_hardcore"]; extra=["electronic"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/cassiopeia-1/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="cassiopeia-2"></a>
## cassiopeia-2 — Quizcarraldo Kneipenquiz

Group: `cassiopeia:quizcarraldo-kneipenquiz`; **legacy-development**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:sonnet:event_types; protocol-failure:sonnet:trial-1; rubric-boundary:party-and-other.

Provenance: [official event](https://www.cassiopeia-berlin.de/event/quizcarraldo-kneipenquiz-111687655); saved `agent-research/benchmark/live/snapshots/cassiopeia.html`, SHA-256 `ca5272b0637afe2c6a5dca73ccd66af681d3cbaab5ff48fd8ff4fccf3b2fa387`; normalized input SHA-256 `815ae1865dcb06f74fb8fea107c741428654cf5fd60bffe80ad5808982b6d277`.

### Supplied classification input

```json
{
  "title": "Quizcarraldo Kneipenquiz",
  "description": "",
  "sourceLabels": [
    "Sonstiges",
    "Kneipenquiz"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "other"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "other",
      "excerpt": "Sonstiges"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/rules/cassiopeia-2/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/jev/cassiopeia-2/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/sonnet/cassiopeia-2/trial-1.json` (hash in manifest).
- sonnet, protocol-failure, development, trial 1, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/cassiopeia-2/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="cassiopeia-3"></a>
## cassiopeia-3 — Super Tuesday

Group: `cassiopeia:super-tuesday`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:jev:music_genres; legacy-primary-mismatch:sonnet:music_genres; rubric-boundary:party-and-other.

Provenance: [official event](https://www.cassiopeia-berlin.de/event/super-tuesday-111639811); saved `agent-research/benchmark/live/snapshots/cassiopeia.html`, SHA-256 `ca5272b0637afe2c6a5dca73ccd66af681d3cbaab5ff48fd8ff4fccf3b2fa387`; normalized input SHA-256 `6c9fe5cf2bd8c1170d04e2fa452b0ad90a9c6d894742dc94d4343af8e53175b4`.

### Supplied classification input

```json
{
  "title": "Super Tuesday",
  "description": "",
  "sourceLabels": [
    "Party",
    "80s, Disco & Hip Hop"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "club_night"
    ],
    "musicGenres": [
      "electronic",
      "hip_hop"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "club_night",
      "excerpt": "Party"
    },
    {
      "head": "musicGenres",
      "tag": "electronic",
      "excerpt": "80s, Disco & Hip Hop"
    },
    {
      "head": "musicGenres",
      "tag": "hip_hop",
      "excerpt": "80s, Disco & Hip Hop"
    }
  ]
}
```

- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["club_night"]. Artifact: `agent-research/benchmark/classification/results/jev/cassiopeia-3/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, test, trial 1, music_genres: predicted=[]; extra=[]; missing=["electronic","hip_hop"]. Artifact: `agent-research/benchmark/classification/results/jev/cassiopeia-3/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["hip_hop"]; extra=[]; missing=["electronic"]. Artifact: `agent-research/benchmark/classification/results/sonnet/cassiopeia-3/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="cassiopeia-4"></a>
## cassiopeia-4 — KHEMMIS

Group: `cassiopeia:khemmis`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:sonnet:event_types; legacy-primary-mismatch:sonnet:music_genres; protocol-failure:sonnet:trial-1.

Provenance: [official event](https://www.cassiopeia-berlin.de/event/khemmis-111646964); saved `agent-research/benchmark/live/snapshots/cassiopeia.html`, SHA-256 `ca5272b0637afe2c6a5dca73ccd66af681d3cbaab5ff48fd8ff4fccf3b2fa387`; normalized input SHA-256 `c7ae6cdb3f7af2fd53e2c3eb3eaefc820df904c61bb89c573f09b115dde7f7a6`.

### Supplied classification input

```json
{
  "title": "KHEMMIS",
  "description": "",
  "sourceLabels": [
    "Konzert",
    "Doom Metal"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "metal"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Konzert"
    },
    {
      "head": "musicGenres",
      "tag": "metal",
      "excerpt": "Doom Metal"
    }
  ]
}
```

- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/sonnet/cassiopeia-4/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, music_genres: predicted=[]; extra=[]; missing=["metal"]. Artifact: `agent-research/benchmark/classification/results/sonnet/cassiopeia-4/trial-1.json` (hash in manifest).
- sonnet, protocol-failure, test, trial 1, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/cassiopeia-4/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="cassiopeia-5"></a>
## cassiopeia-5 — Acres

Group: `cassiopeia:acres`; **legacy-development**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:jev:event_types; rubric-boundary:operational-compounds; stratified-sample:genre:metal.

Provenance: [official event](https://www.cassiopeia-berlin.de/event/acres-111563986); saved `agent-research/benchmark/live/snapshots/cassiopeia.html`, SHA-256 `ca5272b0637afe2c6a5dca73ccd66af681d3cbaab5ff48fd8ff4fccf3b2fa387`; normalized input SHA-256 `a6c0ab60fdf0cced94e859001d91743cbdb1305d4c1fa8a74c1da14a1b6703a9`.

### Supplied classification input

```json
{
  "title": "Acres",
  "description": "",
  "sourceLabels": [
    "Konzert",
    "Metalcore",
    "post-hardcore"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "punk_hardcore",
      "metal"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Konzert"
    },
    {
      "head": "musicGenres",
      "tag": "punk_hardcore",
      "excerpt": "Metalcore"
    },
    {
      "head": "musicGenres",
      "tag": "metal",
      "excerpt": "Metalcore"
    }
  ]
}
```

- jev, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/jev/cassiopeia-5/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="cassiopeia-7"></a>
## cassiopeia-7 — FOREVER YOUNG PARTY

Group: `cassiopeia:forever-young-party`; **legacy-development**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:jev:event_types; rubric-boundary:operational-compounds.

Provenance: [official event](https://www.cassiopeia-berlin.de/event/forever-young-party-111637349); saved `agent-research/benchmark/live/snapshots/cassiopeia.html`, SHA-256 `ca5272b0637afe2c6a5dca73ccd66af681d3cbaab5ff48fd8ff4fccf3b2fa387`; normalized input SHA-256 `e7139df8edac5c0ec56a1389ca2e1d14cbef43ad6075760e4deeb992862aadbe`.

### Supplied classification input

```json
{
  "title": "FOREVER YOUNG PARTY",
  "description": "",
  "sourceLabels": [
    "Party",
    "80s, Rock, New Wave"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "club_night"
    ],
    "musicGenres": [
      "rock",
      "indie_alternative"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "club_night",
      "excerpt": "Party"
    },
    {
      "head": "musicGenres",
      "tag": "rock",
      "excerpt": "80s, Rock, New Wave"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "80s, Rock, New Wave"
    }
  ]
}
```

- jev, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["club_night"]. Artifact: `agent-research/benchmark/classification/results/jev/cassiopeia-7/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-29294"></a>
## heimathafen-29294 — CHOIR! CHOIR! CHOIR!

Group: `heimathafen:choir-choir-choir`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:jev:music_genres; rubric-boundary:subject-reputation-band-name.

Provenance: [official event](https://heimathafen-neukoelln.de/events/choir-choir-choir/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-2.json`, SHA-256 `04856bc79b03a3438f0b052869d38c675894c6d85aa1692df0dc70d8f31ceef6`; normalized input SHA-256 `0149df3594e51539fe4ad5ccce36fbec9a5a28961ddc206ad71182936e91c5f8`.

### Supplied classification input

```json
{
  "title": "CHOIR! CHOIR! CHOIR!",
  "description": "We Will CHOIR! You Nach dem überwältigenden Erfolg ihrer letzten Tour kehrt das kanadische Kult-Mitsing-Event mit einem brandneuen Programm zurück nach Deutschland. Unter dem Titel »We Will CHOIR! You« feiern Daveed Goldman und Nobu Adilman die größten Queen-Hymnen – gemeinsam mit Hunderten begeisterten Sängerinnen und Sängern im Publikum. Das Publikum wird zum Chor, die Bühne zum Fest der Stimmen: Alle sind eingeladen, mitzusingen, zu tanzen und die legendären Songs von Queen mit voller Leidenschaft zu erleben. Wenn es um epische Hymnen geht, gibt es nichts Größeres als Queen! Und es gibt nichts Besseres, als ihre größten Hits in einem Raum voller Queen-Fans lautstark mitzusingen. Also einmal den inneren Freddie Mercury rauslassen, die besten Freunde mitbringen und Harmonien, die das Dach zum Beben bringen erschaffen! Unter dem Motto »Einmal selbst Teil der Show sein!« bringen Choir! Choir! Choir! Menschen zusammen, spannt Brücken und schreibt den Soundtrack des Lebens neu.",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Mitsing-Event"
    }
  ]
}
```

- jev, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["rock"]; extra=["rock"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/jev/heimathafen-29294/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-29311"></a>
## heimathafen-29311 — ALEX SERRA & TOTIDUB WITH THE SPACE CREW

Group: `heimathafen:alex-serra-totidub-with-the-space-crew`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:sonnet:event_types; legacy-primary-mismatch:sonnet:music_genres; protocol-failure:sonnet:trial-1; stratified-sample:genre:folk_world; stratified-sample:genre:rnb_soul.

Provenance: [official event](https://heimathafen-neukoelln.de/events/alex-serra-totidub-with-the-space-crew/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-2.json`, SHA-256 `04856bc79b03a3438f0b052869d38c675894c6d85aa1692df0dc70d8f31ceef6`; normalized input SHA-256 `f5cf10e258d89bc86412984c7c8fdce82a89ce72a6edb4a73657f79d78522e42`.

### Supplied classification input

```json
{
  "title": "ALEX SERRA & TOTIDUB WITH THE SPACE CREW",
  "description": "DUB IS THE WAY TOUR",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-soul",
    "events_tag-saal",
    "events_tag-reggea",
    "events_tag-dub"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "rnb_soul",
      "folk_world"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "rnb_soul",
      "excerpt": "events_tag-soul"
    },
    {
      "head": "musicGenres",
      "tag": "folk_world",
      "excerpt": "events_tag-reggea"
    }
  ]
}
```

- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-29311/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, music_genres: predicted=[]; extra=[]; missing=["rnb_soul","folk_world"]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-29311/trial-1.json` (hash in manifest).
- sonnet, protocol-failure, test, trial 1, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-29311/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-29525"></a>
## heimathafen-29525 — SINA BATHAIE

Group: `heimathafen:sina-bathaie`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:music_genres.

Provenance: [official event](https://heimathafen-neukoelln.de/events/sina-bathaie-2026/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-2.json`, SHA-256 `04856bc79b03a3438f0b052869d38c675894c6d85aa1692df0dc70d8f31ceef6`; normalized input SHA-256 `66041fb48d7003f3708c9115747e0edf153d071b42275833b7503ce9d54e0b83`.

### Supplied classification input

```json
{
  "title": "SINA BATHAIE",
  "description": "White Lotus World Tour 2026",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-saal",
    "events_tag-electronic",
    "events_tag-world-fusion"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "electronic",
      "folk_world"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "electronic",
      "excerpt": "events_tag-electronic"
    },
    {
      "head": "musicGenres",
      "tag": "folk_world",
      "excerpt": "events_tag-world-fusion"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["electronic"]; extra=[]; missing=["folk_world"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-29525/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-29539"></a>
## heimathafen-29539 — AUFRECHT IN DIE SCHRÄGLAGE

Group: `heimathafen:aufrecht-in-die-schr-glage`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:sonnet:event_types; protocol-failure:sonnet:trial-1.

Provenance: [official event](https://heimathafen-neukoelln.de/events/aufrecht-in-die-schraeglage/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `51b4fd6c848fbbb6b041b94758dc8f8a9d4aec296817b08fccccc1df01ac6e0c`.

### Supplied classification input

```json
{
  "title": "AUFRECHT IN DIE SCHRÄGLAGE",
  "description": "Theater mit Blasmusik für eine wankende Spezies",
  "sourceLabels": [
    "events_cat-theater",
    "events_cat-ko-produktionen",
    "events_tag-theater",
    "events_tag-saal",
    "events_tag-zentralkapelle-berlin",
    "events_tag-mehrblickundton"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "theatre_performance"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "theatre_performance",
      "excerpt": "events_cat-theater"
    }
  ]
}
```

- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["theatre_performance"]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-29539/trial-1.json` (hash in manifest).
- sonnet, protocol-failure, test, trial 1, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-29539/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-29581"></a>
## heimathafen-29581 — DOTA MIT STREICHQUARTETT

Group: `heimathafen:dota-mit-streichquartett`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:jev:music_genres.

Provenance: [official event](https://heimathafen-neukoelln.de/events/dota-mit-streichquartett/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `3bdc6aaf27b81227d9d537e9e27c95d14c25e4a14971bff7467bb3aed7685d0c`.

### Supplied classification input

```json
{
  "title": "DOTA MIT STREICHQUARTETT",
  "description": "Live Konzert",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-jazz",
    "events_tag-singer-songwriter",
    "events_tag-saal",
    "events_tag-bossa-nova"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "jazz_blues",
      "folk_world"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "jazz_blues",
      "excerpt": "events_tag-jazz"
    },
    {
      "head": "musicGenres",
      "tag": "folk_world",
      "excerpt": "events_tag-bossa-nova"
    }
  ]
}
```

- jev, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["jazz_blues","folk_world","classical"]; extra=["classical"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/jev/heimathafen-29581/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-29602"></a>
## heimathafen-29602 — DRANGSAL

Group: `heimathafen:drangsal`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:jev:music_genres.

Provenance: [official event](https://heimathafen-neukoelln.de/events/drangsal/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `ef3d680576a963a32ca9f0fc46f67d05175b959218328926d0aab157513629e5`.

### Supplied classification input

```json
{
  "title": "DRANGSAL",
  "description": "10 Jahre »Harieschaim«",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-indie",
    "events_tag-saal",
    "events_tag-new-wave",
    "events_tag-post-punk"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "indie_alternative",
      "punk_hardcore"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "events_tag-indie"
    },
    {
      "head": "musicGenres",
      "tag": "punk_hardcore",
      "excerpt": "events_tag-post-punk"
    }
  ]
}
```

- jev, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["rock","indie_alternative","punk_hardcore"]; extra=["rock"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/jev/heimathafen-29602/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-29664"></a>
## heimathafen-29664 — MARCEL HOPP

Group: `heimathafen:marcel-hopp`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/marcel-hopp/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `2ecfec55bb330fb4c808315d1066663f89d53aff6c52f4bd47a4cd7848702dec`.

### Supplied classification input

```json
{
  "title": "MARCEL HOPP",
  "description": "»Was geht mich das an?« Buchpremiere moderiert von Teresa Bücker",
  "sourceLabels": [
    "events_cat-literatur",
    "events_cat-tacheles",
    "events_tag-buchpremiere",
    "events_tag-saal",
    "events_tag-buchbox"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "talk_reading"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "events_tag-buchpremiere"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["talk_reading"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-29664/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-29675"></a>
## heimathafen-29675 — KAE TEMPEST

Group: `heimathafen:kae-tempest`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; rubric-boundary:subject-reputation-band-name.

Provenance: [official event](https://heimathafen-neukoelln.de/events/kae-tempest/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `712e401c4a3f83f37c5e71a4fe453cc2a454a4ddb08860823d48f30ea37da420`.

### Supplied classification input

```json
{
  "title": "KAE TEMPEST",
  "description": "»Ein Leben lang gesucht« Berliner Buchpremiere – Moderation: Carolin Emcke Kae Tempest aus Südlondon ist ein Multitalent: Neben Spoken Word-Tracks schreibt Kae Gedichte und Romane, entwirft Theaterstücke. Im Rahmen von Literatur LIVE präsentiert Kae Tempest seinen zweiten Roman »Ein Leben lang gesucht«. Carolin Emcke moderiert und Jannik Schümann liest den deutschen Text. Ein herzzerreißendes, erbauendes Buch über die transformative Kraft der Liebe In »Ein Leben lang gesucht« erzählt Kae Tempest sprachgewaltig und unnachahmlich von Familie und Vergebung, Erlösung und Sühne, Sehnsucht und Hingabe. Von den Dingen, die wir suchen, wenn wir uns verstecken, und von dem, was uns findet, wenn wir uns sehen lassen. Rothko Taylor ist wieder angeschwemmt worden, in Edgecliff, der rauen Kleinstadt an der Küste. Vor zwanzig Jahren hatte Rothko sie verlassen. Und auf einmal nähert sich die Vergangenheit in rasender Geschwindigkeit: die Kids auf den Skateboards genau wie früher, die gesplitterten Bänke mit Blick raus aufs Meer, wo Mum mit den Dosen im Klammergriff saß. Der eine nette Ort der Stadt, an dem der Vater nichtsdestotrotz gescheitert ist bei dem Versuch, ein glückliches Zuhause zu errichten. Und dann der Häuserblock von Dionne. Die schöne, außergewöhnliche",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "talk_reading"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "liest den deutschen Text"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["talk_reading"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-29675/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-29935"></a>
## heimathafen-29935 — KACK- UND SACHGESCHICHTEN

Group: `heimathafen:kack-und-sachgeschichten`; **legacy-test-exposed**, und, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/kack-und-sachgeschichten/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `b7e522ccefa163e0e906f5d78d0a982fd631b065459037c8f0203bd765d448cc`.

### Supplied classification input

```json
{
  "title": "KACK- UND SACHGESCHICHTEN",
  "description": "Live Tour 2027: Pogen in Togen",
  "sourceLabels": [
    "events_cat-amusemang",
    "events_tag-live-podcast"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "talk_reading"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "events_tag-live-podcast"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=["concert","talk_reading"]; extra=["concert"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-29935/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-29997"></a>
## heimathafen-29997 — VALERIO LUNDINI

Group: `heimathafen:valerio-lundini`; **legacy-test-exposed**, und, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:sonnet:event_types; protocol-failure:sonnet:trial-1; rubric-boundary:humour-vs-stage.

Provenance: [official event](https://heimathafen-neukoelln.de/events/valerio-lundini/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `1d85fad5baf1280c9b1ec15f116d10869e97319ad5d2b0f10b43f6eab891a142`.

### Supplied classification input

```json
{
  "title": "VALERIO LUNDINI",
  "description": "Il mansplaining spiegato a mia figlia",
  "sourceLabels": [
    "events_cat-amusemang",
    "events_tag-saal",
    "events_tag-stand-up-comedy"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "comedy"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "comedy",
      "excerpt": "events_tag-stand-up-comedy"
    }
  ]
}
```

- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["comedy"]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-29997/trial-1.json` (hash in manifest).
- sonnet, protocol-failure, test, trial 1, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-29997/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30037"></a>
## heimathafen-30037 — BERLIN NEW STAND-UP AWARD

Group: `heimathafen:berlin-new-stand-up-award`; **legacy-development**, en, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: rubric-boundary:party-and-other.

Provenance: [official event](https://heimathafen-neukoelln.de/events/berlin-new-stand-up-award-2026/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `e935ce347812dc4a6fa0b5592d697279e94e3260db1887479cd336d9a3899766`.

### Supplied classification input

```json
{
  "title": "BERLIN NEW STAND-UP AWARD",
  "description": "Grand Final 2026 Hey, you! Welcome to the 7th edition of the Berlin New Stand-Up Award! Berlin’s funniest new comedian have been battling it out over 3 fierce rounds, but only one can be crowned the absolute funniest winner of the Berlin New Stand-up Award 2026. Along with a secret jury, you decide who’s going to snatch this title! So come on down to Heimathafen and enjoy the finalists fight for your laughs and votes! About the Berlin New Stand-Up Award: This year’s Berlin New Stand-Up Award is really the biggest, fiercest, funniest and exciting competition so far! With our brand new fancy finals venue and more prize money than ever – come watch the finest fresh new faces from all around Germany work their guts out for the promise of eternal glory, monumental fame and over 1000 EUR!",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "comedy"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "comedy",
      "excerpt": "comedian"
    }
  ]
}
```


</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30056"></a>
## heimathafen-30056 — HIP HOP LEBT

Group: `heimathafen:hip-hop-lebt`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:music_genres.

Provenance: [official event](https://heimathafen-neukoelln.de/events/hip-hop-lebt/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `695267f5f9c99adbfffcccb23951f1dd2937e863252ca2edde9da74e3a7045ae`.

### Supplied classification input

```json
{
  "title": "HIP HOP LEBT",
  "description": "Live-Podcast + Konzert In dieser Atmosphäre hast du Hip Hop noch nie erlebt! 5 Gäste. 1 Live-Podcast & Exklusive Live-Performances. Ein Abend HIP HOP LEBT. Dich erwartet ein einzigartiges neues Showformat aus Live-Podcast und exklusiven Konzert-Performances von 5 handverlesenen Gästen. Mit Podcast-Host Julia Gröschel sprechen sie über ihre Lebensrealitäten, musikalische Entwicklung und die großen Fragen der Hip-Hop-Kultur: Was bedeutet Hip Hop heute, welche Grenzen dürfen aufgebrochen werden – und was darf die Kultur auf keinen Fall verlieren? Zu Gast: Tom Hengst, Alice Dee, Die P, Danju und Hexer . Mehr anzeigen Über HIP HOP LEBT: Mit ihrem Podcast »Hip Hop Lebt« hat Julia Gröschel in den letzten 4 Jahren eine der spannendsten Plattformen für deutschsprachige Hip-Hop-Kultur aufgebaut, der im Mai 2025 Platz 1 der Top-Musik-Podcast-Charts erreichte und dieses Jahr beim Deutschen Podcast Award in der Kategorie Gesellschaft und (Pop-)Kultur für die Top-3-Shortlist nominiert wurde. In Gesprächen mit OG Keemo, Curse, Toxik, Chimperator, Aggro Berlin, Staiger, Juse Ju, Takt32 und vielen weiteren verbindet sie Musik, Business und persönliche Geschichten, und wirft einen authentischen Blick auf die",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert",
      "talk_reading"
    ],
    "musicGenres": [
      "hip_hop"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Konzert-Performances"
    },
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "Live-Podcast"
    },
    {
      "head": "musicGenres",
      "tag": "hip_hop",
      "excerpt": "Hip Hop"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["pop","hip_hop"]; extra=["pop"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30056/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30136"></a>
## heimathafen-30136 — HAMED ABDEL-SAMAD & CONSTANTIN SCHREIBER IM GESPRÄCH

Group: `heimathafen:hamed-abdel-samad-constantin-schreiber-im-gespr-ch`; **legacy-development**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/hamed-abdel-samad/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `3aac7f3a8f7aa509b586d024cb181fa6a0bbc2b092a18f5562a7f2bde8a81b62`.

### Supplied classification input

```json
{
  "title": "HAMED ABDEL-SAMAD & CONSTANTIN SCHREIBER IM GESPRÄCH",
  "description": "»With God On Their Side. Die unheilvolle Allianz von Politik und Religion« Buchpremiere Hinweis: Diese Veranstaltung wird in das Pfefferberg Theater verlegt. Tickets behalten ihre Gültigkeit. Hamed Abdel-Samad schreibt über seine Befürchtung, dass die Trennung von Macht und Religion nicht nur auf dem Rückzug ist, sondern ihrem Ende entgegen geht. Sein neues Buch ist eine beunruhigende Bestandsaufnahme. Buchpremiere und Gespräch. Weltweit schließen sich autoritäre Regierungen mit fundamentalistischen Bewegungen zusammen. In der islamischen Welt ist dies keine neue Entwicklung. Überraschender ist, wie sehr Putins Regime durch die russisch-orthodoxe Kirche unterstützt wird. Erschütternd die Entwicklung in den USA. Xi Jinping sichert in Peking seine Macht mit Hilfe des Konfuzianismus, Netanjahu regiert mit Unterstützung orthodoxer Abgeordneter. Auch in Europa machen Rechtspopulisten und antiliberale Glaubensrichtungen gemeinsame Sache. Hamed Abdel-Samads Buch ist eine beunruhigende Bestandsaufnahme. Er fürchtet, dass das aufklärerische Projekt, die Trennung von Macht und Religion, nicht nur auf dem Rückzug ist, sondern dem Ende entgegen geht. »With God On Their Side« erscheint im Oktober 2026, dtv Verlagsgesellschaft mbH & Co.",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "talk_reading"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "Buchpremiere"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, event_types: predicted=["theatre_performance","talk_reading"]; extra=["theatre_performance"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30136/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30152"></a>
## heimathafen-30152 — FOTZENSCHLEIMPOWER GEGEN RAUBTIER- KAPUTTALISMUS

Group: `heimathafen:fotzenschleimpower-gegen-raubtier-kaputtalismus`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:music_genres; legacy-primary-mismatch:sonnet:event_types; protocol-failure:sonnet:trial-1; rubric-boundary:humour-vs-stage.

Provenance: [official event](https://heimathafen-neukoelln.de/events/fotzenschleimpower-gegen-raubtierkaputtalismus/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `d0e0eb9e9cdfc653ccd91cef732e3df24322b5f795cfb83427a0ae4c254610f7`.

### Supplied classification input

```json
{
  "title": "FOTZENSCHLEIMPOWER GEGEN RAUBTIER- KAPUTTALISMUS",
  "description": "Gastspiel von und mit Mateja Meded Hinweis: In dieser Produktion kommen Beschreibungen von Kriegs-, Flucht- und Gewalterfahrungen vor. Zwischen Balkan-Wut und Berliner Schnauze entfaltet sich ein radikal persönlicher Abend: laut, verletzlich, witzig und hochpolitisch. Rasiermesserscharf richtet sich diese Solo-Performance gegen Scham, Anpassung und kulturelles Wohlverhalten. Was passiert, wenn wir nicht mehr gefallen wollen? Mehr anzeigen »Fotzenschleimpower« ist kein Stück. Es ist ein ghettolektualer Aufstand mit Humor, eine Überlebensstrategie, ein kollektiver Schrei gegen Scham, Anpassung, Klasse und kulturelles Wohlverhalten. Als erstes Stück der Festwochen war Fotzenschleimpower sofort ausverkauft. Nicht, weil es brav war – sondern weil es getroffen hat. Und vielleicht auch weil zum ersten mal empowert, ohne Opfermigrantenstadltheaterfolklore, darüber erzählt wird, was es heißt eine Frau mit Fluchthintergrund zu sein. Zwischen Balkan-Wut, Berliner Schnauze, Pop, Trauma, Körper, Lust und Klassenrealität entfaltet sich eine radikal persönliche Performance: autofiktional, laut, verletzlich, witzig und unverschämt politisch. Ein Stück über Berlin – über Herkunft, Aufstiegsmärchen, Gentrifizierung, Prekarität,",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "theatre_performance"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "theatre_performance",
      "excerpt": "Solo-Performance"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["pop"]; extra=["pop"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30152/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["theatre_performance"]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30152/trial-1.json` (hash in manifest).
- sonnet, protocol-failure, test, trial 1, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30152/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30235"></a>
## heimathafen-30235 — DER GOTT DES GEMETZELS

Group: `heimathafen:der-gott-des-gemetzels`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; rubric-boundary:humour-vs-stage.

Provenance: [official event](https://heimathafen-neukoelln.de/events/der-gott-des-gemetzels/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `dc9f08b8f6b69c329a46923b7d5161ded831428b8fadadbfe757ec534b3efdea`.

### Supplied classification input

```json
{
  "title": "DER GOTT DES GEMETZELS",
  "description": "In Deutscher Gebärdensprache mit simultaner Übersetzung in Lautsprache Das preisgekrönte Kammerspiel von Yasmina Reza wird von DIE VISIONÄRE e.V. erstmals in deutscher Gebärdensprache und mit simultaner Übersetzung inszeniert. Ein Aufeinandertreffen zweier gegensätzlicher Elternpaare, das sich schnell zu einer Zimmerschlacht entwickelt. Der Gott des Gemetzels startet mit einer eigentlich kleinen Sache: Zwei Kinder streiten sich, eines wird dabei verletzt. Die Eltern treffen sich daraufhin in einer Wohnung, um die Angelegenheit ruhig und vernünftig zu klären. Zumindest ist das der Plan. Doch die gute Stimmung hält nicht lange. Aus dem höflichen Gespräch wird schnell ein Schlagabtausch. Vorwürfe fliegen, alte Konflikte brechen auf und die Erwachsenen verhalten sich zunehmend selbst wie Kinder. Die Fronten wechseln ständig, Allianzen entstehen und zerfallen, und niemand behält wirklich die Kontrolle. Mit viel schwarzem Humor zeigt das Stück, wie schnell zivilisiertes Verhalten kippen kann – und wie dünn die Grenze zwischen Vernunft und Eskalation tatsächlich ist. Gewinner*innen gibt es am Ende keine.",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "theatre_performance"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "theatre_performance",
      "excerpt": "Kammerspiel"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=["talk_reading"]; extra=["talk_reading"]; missing=["theatre_performance"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30235/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30262"></a>
## heimathafen-30262 — VICTOR PATRASCAN

Group: `heimathafen:victor-patrascan`; **legacy-test-exposed**, en, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/victor-patrascan/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `df2e8e1423c8155cea22c88e08b3f20ec6c509b1be02be959b48d2bbe4825f65`.

### Supplied classification input

```json
{
  "title": "VICTOR PATRASCAN",
  "description": "Stand up Comedy in broken English note: The show will be held entirely in English. Laugh with Europe’s comedy nomad, Victor Pãtrãşcan – the rebel comedian-philosopher whose sharp jokes have taken him to about 60 countries, millions of screens, and even onto a few government watchlists (true story: he’s officially banned by the new Georgian Government for being ‘too funny’). Bold insights, unscripted moments, and cheeky observations that make you think long after you laugh – he doesn’t provoke just to shock; with curiosity and care, he dives into politics, culture, religion, identity, and the topics we argue about online but laugh about in real life. Victor Pãtrãşcan is a Romanian stand-up comedian and social commentator – and quite possibly the only comedian in the world who’s permanently on tour. Without a home base, Victor has spent the past 5 years performing his self-produced shows across Europe, Asia, and the Middle East. He has no agents, no sponsors, no industry involvement – he produces, promotes, and performs every single show himself. Thanks to the audiences who keep showing up at his shows, he doesn’t have to compromise on what he jokes about.",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "comedy"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "comedy",
      "excerpt": "comedian"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=["concert","comedy"]; extra=["concert"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30262/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30272"></a>
## heimathafen-30272 — MICHAEL KOCH

Group: `heimathafen:michael-koch`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:music_genres; legacy-primary-mismatch:jev:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/michael-koch/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `053140c710a7f0a3f6b6b3ec3830b6d92650f6d2c256b304e14867c1ea293ca6`.

### Supplied classification input

```json
{
  "title": "MICHAEL KOCH",
  "description": "Ich mach mal Piano Der Abend ist ein Wechselspiel aus berührender Klaviermusik und inspirierender Worte. Die Musik öffnet Herzräume, die Worte laden ein, innezuhalten, zu reflektieren und wieder bei sich selbst anzukommen – jenseits von Alltag, Tempo und Erwartungen. Seit über 30 Jahren wirkt Michael Koch als Komponist und Produzent. Seine Konzerte verbinden Neoklassik, persönliche Gedanken und stille Momente zu einem Abend, der lange nachklingt. Ein Abend mit Michael Koch ist mehr als ein Konzert: Es ist eine bewusste Auszeit. Wenn du spürst, dass dir Ruhe, Tiefe und echte Verbindung gerade guttun, dann ist dieser Abend für dich.",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "classical"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Konzerte"
    },
    {
      "head": "musicGenres",
      "tag": "classical",
      "excerpt": "Neoklassik"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, music_genres: predicted=[]; extra=[]; missing=["classical"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30272/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=["concert","talk_reading"]; extra=["talk_reading"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/jev/heimathafen-30272/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30335"></a>
## heimathafen-30335 — JAMIE BAUM QUARTET, ANKE HELFRICH TRIO & JUDITH OWEN SEPTETT

Group: `heimathafen:jamie-baum-quartet-anke-helfrich-trio-judith-owen-septett`; **legacy-development**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:sonnet:event_types; legacy-primary-mismatch:sonnet:music_genres; protocol-failure:sonnet:trial-1.

Provenance: [official event](https://heimathafen-neukoelln.de/events/jamie-baum-quartet-anke-helfrich-trio/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `bb155a28305542e134910a16b7e927ef6d72091faba8d0170cc395db13da5089`.

### Supplied classification input

```json
{
  "title": "JAMIE BAUM QUARTET, ANKE HELFRICH TRIO & JUDITH OWEN SEPTETT",
  "description": "JazzNights Special",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-jazz",
    "events_tag-konzert"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "jazz_blues"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "jazz_blues",
      "excerpt": "events_tag-jazz"
    }
  ]
}
```

- sonnet, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30335/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, development, trial 1, music_genres: predicted=[]; extra=[]; missing=["jazz_blues"]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30335/trial-1.json` (hash in manifest).
- sonnet, protocol-failure, development, trial 1, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30335/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30373"></a>
## heimathafen-30373 — HEROES

Group: `heimathafen:heroes`; **legacy-development**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/heroes/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `61fac42d84bec06b1ccac4d892c5c039be7f4af7f6efc57a89052e3f7464682a`.

### Supplied classification input

```json
{
  "title": "HEROES",
  "description": "Ein Stück über Held*innen, Mut und Gemeinschaft vom Jugendclub Active Player NK Was würde passieren, wenn all die Angst, all die Unsicherheit und der Unmut um uns herum auf Mut träfe? Die Jugendlichen aus Neukölln begeben sich auf die Suche nach dem wahren Heldentum von heute. In Bewegung und Tanz suchen sie nach Antworten. Das ist sehr persönlich, und es wird schnell klar: Ohne Gemeinschaft keine HEROES. Es geht um Angst, um Entscheidungen und um den Moment, in dem man sich trotzdem traut. Ohne Superkräfte, aber mit viel Herz zeigen die Jugendlichen, dass Held*innen überall sein können, auch mitten im Alltag. Kommt vorbei und erlebt, was Mut bewegen kann – vielleicht genau in dem Moment. Das ZUGABE TICKET ergänzt den Ticketkauf um eine freiwillige Zugabe. So unterstützt du Künstler*innen und unsere besonderen Community-Formate. Mehr",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "theatre_performance"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "theatre_performance",
      "excerpt": "Ein Stück"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["theatre_performance"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30373/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30387"></a>
## heimathafen-30387 — TOXISCHE POMMES

Group: `heimathafen:toxische-pommes`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:sonnet:event_types; protocol-failure:sonnet:trial-1; stratified-sample:type:theatre_performance.

Provenance: [official event](https://heimathafen-neukoelln.de/events/toxische-pommes/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `ff79d72407e57cd3681d825b0920c7cb7446bcb04f7aeca83d63bd47707f0294`.

### Supplied classification input

```json
{
  "title": "TOXISCHE POMMES",
  "description": "Wunschlos unglücklich",
  "sourceLabels": [
    "events_cat-amusemang",
    "events_cat-tacheles",
    "events_tag-theater",
    "events_tag-soloprogramm"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "theatre_performance"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "theatre_performance",
      "excerpt": "events_tag-theater"
    }
  ]
}
```

- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["theatre_performance"]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30387/trial-1.json` (hash in manifest).
- sonnet, protocol-failure, test, trial 1, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30387/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30396"></a>
## heimathafen-30396 — LAURA MISCH

Group: `heimathafen:laura-misch`; **legacy-development**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:music_genres.

Provenance: [official event](https://heimathafen-neukoelln.de/events/laura-misch/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `763fa776ed1b99515541a31cf193af8dfef74f813d238149eb7e68bf49a2fac3`.

### Supplied classification input

```json
{
  "title": "LAURA MISCH",
  "description": "Live",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-jazz",
    "events_tag-electronica",
    "events_tag-alternative-pop"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "indie_alternative",
      "pop",
      "electronic",
      "jazz_blues"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "events_tag-alternative-pop"
    },
    {
      "head": "musicGenres",
      "tag": "pop",
      "excerpt": "events_tag-alternative-pop"
    },
    {
      "head": "musicGenres",
      "tag": "electronic",
      "excerpt": "events_tag-electronica"
    },
    {
      "head": "musicGenres",
      "tag": "jazz_blues",
      "excerpt": "events_tag-jazz"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, music_genres: predicted=["indie_alternative","pop","jazz_blues"]; extra=[]; missing=["electronic"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30396/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30454"></a>
## heimathafen-30454 — ELDER ISLAND

Group: `heimathafen:elder-island`; **legacy-development**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:music_genres.

Provenance: [official event](https://heimathafen-neukoelln.de/events/elder-island/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `8844097cbb659b21bab8f239f8da6b8028965ad69483a3e83b8aef394ca515fd`.

### Supplied classification input

```json
{
  "title": "ELDER ISLAND",
  "description": "2026",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-indie",
    "events_tag-neo-soul",
    "events_tag-indietronica"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "indie_alternative",
      "electronic",
      "rnb_soul"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "events_tag-indie"
    },
    {
      "head": "musicGenres",
      "tag": "electronic",
      "excerpt": "events_tag-indietronica"
    },
    {
      "head": "musicGenres",
      "tag": "rnb_soul",
      "excerpt": "events_tag-neo-soul"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, music_genres: predicted=["indie_alternative","rnb_soul"]; extra=[]; missing=["electronic"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30454/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30512"></a>
## heimathafen-30512 — GOLDIE BOUTILIER

Group: `heimathafen:goldie-boutilier`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/goldie-boutilier/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `3da3c8b25451a09ea4003a584fd06e44245082d269ec6c6f6adb9e32e07ced4f`.

### Supplied classification input

```json
{
  "title": "GOLDIE BOUTILIER",
  "description": "Party Tour ‘26",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-noir-pop",
    "events_tag-alt-country",
    "events_tag-konzert",
    "events_tag-pop"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "pop",
      "folk_world"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "pop",
      "excerpt": "events_tag-noir-pop"
    },
    {
      "head": "musicGenres",
      "tag": "folk_world",
      "excerpt": "events_tag-alt-country"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=["concert","club_night"]; extra=["club_night"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30512/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30522"></a>
## heimathafen-30522 — SILVI CARLSSON

Group: `heimathafen:silvi-carlsson`; **legacy-development**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/silvi-carlsson/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `7d425e3fd8ca4162d8344e7136c59f12c878160cc620324e26812256809e0aad`.

### Supplied classification input

```json
{
  "title": "SILVI CARLSSON",
  "description": "»Good Girl Exit« Vom Ende der weiblichen Verfügbarkeit – Buchpremiere Was wäre, wenn Nettsein kein Charakterzug, sondern ein Überlebensmechanismus ist? In diesem Buch verabschiedet sich Silvi Carlsson von der Rolle der immer braven, verständnisvollen Frau. Radikal, persönlich und politisch schreibt Carlsson über People Pleasing, emotionale Verfügbarkeit und weibliche Sozialisation. Mehr anzeigen Was passiert, wenn wir uns erlauben, nicht immer für andere da zu sein und unsere eigenen Bedürfnisse ernst zu nehmen? Sie zeigt, wie tief der Good-Girl-Komplex in Beziehungen, Karrieren und Körpern wirkt – und was geschieht, wenn wir Männer nicht länger ins Zentrum unseres Denkens stellen. »Good Girl Exit« erscheint am 31.7.2026 im Piper Verlag Das ZUGABE TICKET ergänzt den Ticketkauf um eine freiwillige Zugabe. So unterstützt du Künstler*innen und unsere besonderen Community-Formate. Mehr",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "talk_reading"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "Buchpremiere"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["talk_reading"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30522/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30572"></a>
## heimathafen-30572 — EAST FOREST

Group: `heimathafen:east-forest`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: stratified-sample:genre:electronic.

Provenance: [official event](https://heimathafen-neukoelln.de/events/east-forest/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `bc4745a5de79e14490cb545b47842186aaac34bb2acbec3398da801e4658081a`.

### Supplied classification input

```json
{
  "title": "EAST FOREST",
  "description": "Konzert",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-ambient",
    "events_tag-electronic",
    "events_tag-downtempo"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "electronic"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "electronic",
      "excerpt": "events_tag-ambient"
    }
  ]
}
```


</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30603"></a>
## heimathafen-30603 — TATTY MACLEOD

Group: `heimathafen:tatty-macleod`; **legacy-test-exposed**, en, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: stratified-sample:language:en; stratified-sample:type:comedy.

Provenance: [official event](https://heimathafen-neukoelln.de/events/tatty-macleod/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `a3a6162c223b0fedeac8ec5cc73493856ce1c2a75199f38b656a33e02773582b`.

### Supplied classification input

```json
{
  "title": "TATTY MACLEOD",
  "description": "Things my mother did note: The show will be held entirely in English. The hugely popular comedian and ‘French TikTok Lady’ returns with a brand new show (performed in English) In August 2025, Tatty posted a video of her 73 year old mum digging a trench on social media. 25 million views later and DIY Liz is a viral sensation. This year Tatty turns the same age as ‘Trench Lady’ was when she had her. In her new stand-up comedy show, Tatty reviews her mum’s life choice and contrasts it against her own to try and answer the age old question: am I becoming my",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "comedy"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "comedy",
      "excerpt": "stand-up comedy"
    }
  ]
}
```


</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30651"></a>
## heimathafen-30651 — SOPHIA FRITZ & DANIEL SCHREIBER

Group: `heimathafen:sophia-fritz-daniel-schreiber`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/sophia-fritz-daniel-schreiber/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `64923c0f1b662af88bcad96f809815d56815edb50d6787634d82d823ee622234`.

### Supplied classification input

```json
{
  "title": "SOPHIA FRITZ & DANIEL SCHREIBER",
  "description": "»Der Mann, das Opfer« Buchpremiere Männer: Opfer des Patriarchats? Dieser Frage gehen die Bestseller-Autor*innen Sophia Fritz und Daniel Schreiber anlässlich der Buchpremiere von »Der Mann, das Opfer« auf den Grund. Sei dabei, diskutiere und feiere mit uns und den Autor*innen Premiere im Heimathafen Neukölln! Mehr anzeigen Nach ihrem Bestseller »Toxische Weiblichkeit« formuliert Sophia Fritz eine empathische Kritik des Mannseins, die nicht anklagt, sondern verstehen will. Der Mann, ein Opfer? Nein – und ja. Noch immer sind es vor allem Männer, die regieren, besitzen, entscheiden, gewinnen. Doch hinter der Dominanz zeigt sich eine widersprüchliche Wirklichkeit: Männer blocken ab, setzen sich über andere hinweg, schweigen und verschwinden. Sie fehlen, in Familien und Partnerschaften, einander und sich selbst. Ausgehend vom Verlust ihres Bruders erkundet Sophia Fritz das Mannwerden in der Gegenwart. Sie sucht nach den kulturellen und emotionalen Mechanismen, die erklären, warum Männlichkeit in ihrer heutigen Form so viel Schmerz erzeugt – für die, die sie verkörpern, und für jene, die unter ihr leiden. Nach »Toxische Weiblichkeit« ist »Der Mann, das Opfer« eine dringend gebotene und empathische Kritik patriarchaler",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "talk_reading"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "Buchpremiere"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["talk_reading"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30651/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30674"></a>
## heimathafen-30674 — DIE RIXDORFER PERLEN

Group: `heimathafen:die-rixdorfer-perlen`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:sonnet:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/die-rixdorfer-perlen-operation-abendsonne/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `395b5264594f817f6fc7a5dbbb576e2bb37a8c5b185178e4e352fbb7f612c36e`.

### Supplied classification input

```json
{
  "title": "DIE RIXDORFER PERLEN",
  "description": "Operation Abendsonne Drei Neuköllner Originale, eine viel zu kleine Rente und ein gewagter Plan. In ihrem neuen Stück wagen sich die Rixdorfer Perlen mitten hinein in den Berliner Bürokratie-Dschungel. Mit Witz, Musik und Herz erzählen sie vom Kampf um die Würde im Alter, von echter Freundschaft und der Frage, was ein Leben voller Arbeit heute noch wert ist. Mehr anzeigen Wie alle vorausschauenden Menschen haben auch die Rixdorfer Perlen (Barfrau Marianne, Sexarbeiterin Jule und Putzkraft Mieze) bisher erfolgreich die Augen vor ihrer Altersvorsorge verschlossen. Das Leben in Ungewissheit könnte so schön sein. Wer kann denn auch ahnen, dass sich die Deutsche Rentenversicherung selbst bei einem meldet – ungefragt! Die Stimmung ist jedenfalls im Eimer. Die Perlen begreifen schlagartig, dass sie sofort handeln müssen. Und was bietet sich bei ihren bürgernahen Qualifikationen mehr an als der Dienst in einer Berliner Behörde? Operation Abendsonne* ist geboren: Ein fast genialer Coup. Was soll da schon schiefgehen? Im neuen Stück der RIXDORFER PERLEN wagen sich die drei Neuköllner Originale als unverblümte Quereinsteiger todesmutig mitten hinein in den Berliner Bürokratie-Dschungel. Mit Witz, Musik und Herz",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "theatre_performance"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "theatre_performance",
      "excerpt": "neuen Stück"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["theatre_performance"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30674/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=["comedy","theatre_performance"]; extra=["comedy"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30674/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30756"></a>
## heimathafen-30756 — ŞEYDA KURT & MARIA POPOV

Group: `heimathafen:eyda-kurt-maria-popov`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:archived-lexical-rules:music_genres; rubric-boundary:subject-reputation-band-name; stratified-sample:input-mode:description_only_ablation; stratified-sample:type:talk_reading.

Provenance: [official event](https://heimathafen-neukoelln.de/events/seyda-kurt-und-maria-popov/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `633495cff4feb32cfb0c0d25cba8b452f7e9632a694ccf4fc3042a6ef2a606f9`.

### Supplied classification input

```json
{
  "title": "ŞEYDA KURT & MARIA POPOV",
  "description": "»Zeit der Monster« Buchpremiere Endlich erscheint der erste Roman der vielfach prämierten Publizistin Şeyda Kurt! Sei unbedingt dabei, wenn wir zusammen mit ihr und der Journalistin Maria Popov die Buchpremiere von »Zeit der Monster« feiern dürfen – Pop, Gesellschaftsroman, Tragikomödie. Mehr anzeigen Der Ort ist ein Stadtviertel. Die Zeit ist die Apokalypse. Das glauben jedenfalls immer mehr, angestachelt von einer durchs Netz rasenden Prophezeiung. Durch das wilde, kaputte Viertel, in dem man trotz allem zusammenhält, streift währenddessen die junge Sanya, eine Pistole im Rucksack – bis sie eines Tages eine seltsame Gestalt trifft. Zwischen furiosem Epos und buntestem Pop, zwischen existenzieller Oper und wärmster Soap-Opera fragt Şeyda Kurt, welche Chancen im Zerfall aller Ordnungen liegen. Sanya und ihre schillernde Wahlfamilie sind tief verstrickt in die über Grenzen und Zeiten reichende Geschichte ihrer Gemeinschaft. Können wir anders leben? Aufwühlend, klug und alles verändernd ruft dieses Ereignis von einem Romandebüt: Ja. Das ZUGABE TICKET ergänzt den Ticketkauf um eine freiwillige Zugabe. So unterstützt du Künstler*innen und unsere besonderen Community-Formate. Mehr",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "talk_reading"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "Buchpremiere"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["talk_reading"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30756/trial-1.json` (hash in manifest).
- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["pop","classical"]; extra=["pop","classical"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30756/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30772"></a>
## heimathafen-30772 — RAZORLIGHT

Group: `heimathafen:razorlight`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:jev:music_genres; stratified-sample:genre:punk_hardcore.

Provenance: [official event](https://heimathafen-neukoelln.de/events/razorlight/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `adee3d0deec9ce57e72a88543d538b6bb06350362c6c68bb67d6a63a9b0836f2`.

### Supplied classification input

```json
{
  "title": "RAZORLIGHT",
  "description": "»America« 20th Anniversary Tour",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-post-punk-revival",
    "events_tag-konzert",
    "events_tag-indie-rock"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "rock",
      "indie_alternative",
      "punk_hardcore"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "rock",
      "excerpt": "events_tag-indie-rock"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "events_tag-indie-rock"
    },
    {
      "head": "musicGenres",
      "tag": "punk_hardcore",
      "excerpt": "events_tag-post-punk-revival"
    }
  ]
}
```

- jev, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["rock","indie_alternative"]; extra=[]; missing=["punk_hardcore"]. Artifact: `agent-research/benchmark/classification/results/jev/heimathafen-30772/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30834"></a>
## heimathafen-30834 — PATRICK SNOW

Group: `heimathafen:patrick-snow`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: rubric-boundary:subject-reputation-band-name.

Provenance: [official event](https://heimathafen-neukoelln.de/events/patrick-snow/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `8a17dbf8a7dc331dd1e4e866535d94dd1cf12fe250ee920448c272985a51cd2e`.

### Supplied classification input

```json
{
  "title": "PATRICK SNOW",
  "description": "Love Stories Sänger und Songwriter Patrick Snow ist erstmals mit einem Solo-Programm auf Tour. Nah, pur, direkt und in intimer Theateratmosphäre präsentiert er seine neue Show »Love Stories – Die schönsten Liebeslieder der letzten 100 Jahre« Mehr anzeigen Die Liebe ist das inspirierendste auf dieser Welt – das zeigen nicht zuletzt die unzähligen Kunstwerke, die durch sie entstehen konnten. Patrick Snow faszinieren dabei vor allem all die wundervollen Songs, die die Liebe hervorgebracht hat – und widmet diesen nun einen ganz besonderen Konzertabend. Die Siebziger Jahre sind das Jahrzehnt der Liedermacher. Elton John, Billy Joel, Neil Diamond und viele mehr sangen in nie da gewesener Weise von der Liebe. Der Beginn einer neuen Ära, die bis heute deutlich ihre Spuren hinterlässt – in den Herzen der Menschen und in den Federn aktueller Songwriter. Einer davon ist Patrick Snow selbst. In »Love Stories« erleben wir ihn an der Gitarre und am Klavier, wenn er seine eigenen Songs und Geschichten teilt und einige der größten Love Songs der letzten fünfzig Jahre interpretiert.",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Konzertabend"
    }
  ]
}
```


</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30843"></a>
## heimathafen-30843 — ALEXANDRA STANIĆ

Group: `heimathafen:alexandra-stani`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:jev:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/alexandra-stanic/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `08cecab39c57f5523b695c6a39d60c65bf3dd657ccac331034d732bbce6600c2`.

### Supplied classification input

```json
{
  "title": "ALEXANDRA STANIĆ",
  "description": "»Ausländergöre« Buchpremiere Ausgehend von ihrer eigenen Migrationsgeschichte, dem Aufwachsen zwischen Frittatensuppe und Ćevapčići, ihrer queeren Selbstfindung und ihrem Werdegang zu einer der wichtigsten kritischen Stimmen des deutschsprachigen Social Media verwebt Alex Stanić ihre Lebensgeschichte mit pointierter Analyse der gesellschaftlichen Entwicklungen. Mehr anzeigen »Du wirst immer eine Ausländerin sein, ganz egal, wie gut dein Deutsch ist.« Alex Stanić ist 12 Jahre alt, als sie diesen Satz hört, ausgesprochen von einem Stammgast ihrer bosnischen Eltern, die ein Wirtshaus betreiben. Ein Satz, der seine Schatten vorauswirft: Rechte Gedanken und Werte sind aus den Gaststuben und Wohnzimmern in die 8-Uhr-Nachrichten, die Feuilletons und Regierungsprogramme gewandert. Ausländergöre, Sozialschmarotzerin, Kulturbeschmutzerin, Švabica, Männerhasserin, Kampflesbe – In ihrem ersten Sachbuch wird jede dieser Zuschreibungen für Stanić zum erzählerischen Ausgangspunkt, um Klassenfragen, Misogynie und Rechtspopulismus zu beleuchten. Auf berührende Art und Weise zeigt sie auf, vor welchen Herausforderungen mehrfach marginalisierte Personen stehen und welche Brücken es zu bauen gilt, um diese zu überwinden. Stanić",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "talk_reading"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "Buchpremiere"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["talk_reading"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30843/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["talk_reading"]. Artifact: `agent-research/benchmark/classification/results/jev/heimathafen-30843/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30893"></a>
## heimathafen-30893 — CAROLIN EMCKE

Group: `heimathafen:carolin-emcke`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/carolin-emcke-2026/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `01ac6ff7e46341bbc91ca20891a74dbf03be075608ba4a1218060b23f6790447`.

### Supplied classification input

```json
{
  "title": "CAROLIN EMCKE",
  "description": "»Was zählt ein Mensch?« Buchpremiere – Moderation: Hanno Hauenstein Was bedeutet radikaler Humanismus? Seit über 20 Jahren reist Carolin Emcke nach Israel-Palästina. Zuletzt war sie dort, um mit Menschen aus Bee’ri oder Jenin, aus Tel Aviv oder Ramallah zu sprechen – und die toten Winkel der Empathie im hiesigen Diskurs auszuleuchten. Mehr anzeigen Gibt es Grenzen der Einfühlung in andere? Wozu verpflichtet uns die Erinnerung an die Geschichte? Gibt es Grenzen der Pflicht, im Namen der Menschenrechte zu sprechen? Oder darf nichts uns daran hindern, die anderen als Teil des universalen Wirs wahrzunehmen? Carolin Emcke stellte sich diese Fragen bereits vor dem 7. Oktober und Gaza. Aber seither sind sie noch dringlicher. Es geht letztlich um die existenzielle Frage: Was zählt ein Mensch? Carolin Emcke , geboren 1967, studierte Philosophie in London, Frankfurt/Main und Harvard. Sie promovierte über den Begriff »kollektiver Identitäten«. Von 1998 bis 2013 bereiste Carolin Emcke weltweit Krisenregionen und berichtete darüber. 2003/2004 war sie als Visiting Lecturer für Politische Theorie an der Yale University. Sie ist freie Publizistin und engagiert sich immer wieder mit künstlerischen Projekten und Interventionen, u.a. die Thementage »Krieg erzählen«",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "talk_reading"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "Buchpremiere"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["talk_reading"]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30893/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30905"></a>
## heimathafen-30905 — BENJAMIN STEER

Group: `heimathafen:benjamin-steer`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:sonnet:event_types; legacy-primary-mismatch:sonnet:music_genres; protocol-failure:sonnet:trial-1.

Provenance: [official event](https://heimathafen-neukoelln.de/events/benjamin-steer/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `65ad78c600a88584100de84c700484eff1da434c7f631d29d772c9de00d205ab`.

### Supplied classification input

```json
{
  "title": "BENJAMIN STEER",
  "description": "The Outrageously Confused Internally Optimistic Tour",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-singer-songwriter",
    "events_tag-pop",
    "events_tag-indie-pop"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "indie_alternative",
      "pop"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "events_tag-indie-pop"
    },
    {
      "head": "musicGenres",
      "tag": "pop",
      "excerpt": "events_tag-pop"
    }
  ]
}
```

- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30905/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, music_genres: predicted=[]; extra=[]; missing=["indie_alternative","pop"]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30905/trial-1.json` (hash in manifest).
- sonnet, protocol-failure, test, trial 1, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/heimathafen-30905/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30946"></a>
## heimathafen-30946 — MICKY OVERMAN

Group: `heimathafen:micky-overman`; **legacy-test-exposed**, und, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/micky-overman/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `70b18a05165f3eb09afbcb59b8d85fda760b9945f9348a73f6408f650fda6d44`.

### Supplied classification input

```json
{
  "title": "MICKY OVERMAN",
  "description": "Tour 2027",
  "sourceLabels": [
    "events_cat-amusemang",
    "events_tag-comedy"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "comedy"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "comedy",
      "excerpt": "events_tag-comedy"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=["concert","comedy"]; extra=["concert"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30946/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-30969"></a>
## heimathafen-30969 — PATRICK SPICER

Group: `heimathafen:patrick-spicer`; **legacy-test-exposed**, und, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://heimathafen-neukoelln.de/events/patrick-spicer/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `85db0a6771b1e9eb68b31e51a5ca6f7fae381222569b8cf89d1f860e3a71b1ef`.

### Supplied classification input

```json
{
  "title": "PATRICK SPICER",
  "description": "Tour 2027 Hinweis: Die Show findet auf Englisch statt. Spicer ist bekannt für seinen unverwechselbar entspannten, verspielten Bühnenstil und sein schräges, unberechenbares Writing. Nach seiner restlos ausverkauften Tour PIVOTAL durch UK und Europa kehrt Patrick Spicer mit einer heiß erwarteten neuen Stunde zurück. Mehr anzeigen Als Finalist des Leicester Square Comedian of the Year, Amused Moose New Comic Award, Chortle Best Newcomer und Leicester Mercury Comedian of the Year ist er einer der meistbeachteten Stand-ups seiner Generation. Er ist Stamm-Act an Kultstätten wie dem Angel Comedy, Top Secret Comedy Club und Backyard Comedy. Sein Writing war auf Channel 4 sowie BBC 1 & 3 zu sehen, und er hat im BBC2-Format The Mash Report performed. »Comedy masterclass« – Mumble Comedy »Natural… not a flicker of hesitation« – The Skinny »Well thought out and very funny« – Broadway Baby »An engaging and natural Storyteller« – The",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "comedy"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "comedy",
      "excerpt": "Comedian"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=["concert","comedy"]; extra=["concert"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/heimathafen-30969/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-31024"></a>
## heimathafen-31024 — BAC

Group: `heimathafen:bac`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: stratified-sample:genre:hip_hop.

Provenance: [official event](https://heimathafen-neukoelln.de/events/bac/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `076bfb9ed8f4773e7c7c8bdd4c9beb93dc47a233698f8d2a6842610132f32469`.

### Supplied classification input

```json
{
  "title": "BAC",
  "description": "Meine Stadt Tour 2027",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-pop",
    "events_tag-deutschrap",
    "events_tag-rap-pop"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "pop",
      "hip_hop"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "pop",
      "excerpt": "events_tag-pop"
    },
    {
      "head": "musicGenres",
      "tag": "hip_hop",
      "excerpt": "events_tag-deutschrap"
    }
  ]
}
```


</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-31151"></a>
## heimathafen-31151 — AUF TAKT! DAS PODCAST-KONZERT

Group: `heimathafen:auf-takt-das-podcast-konzert`; **legacy-test-exposed**, de, description_only_ablation. Fresh-held-out eligible: **no**.

Selection: rubric-boundary:advertised-mixed-programme.

Provenance: [official event](https://heimathafen-neukoelln.de/events/auf-takt-das-podcast-konzert/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `74737b7857e5618191e90b7256b4ffd2599b2642dd08a25d5c3562fd57505cd2`.

### Supplied classification input

```json
{
  "title": "AUF TAKT! DAS PODCAST-KONZERT",
  "description": "Wo Musik auf Geschichten trifft Musik ist mehr als Klang. Die großen Werke der klassischen Musik sind aus dem Leben ihrer Komponist*innen entstanden – aus persönlichen Erfahrungen, aus den Umbrüchen ihrer Zeit und aus dem Wunsch, etwas mitzuteilen, das sich in Worten allein nicht fassen lässt. »Auf Takt!« macht diese Hintergründe hörbar. Mehr anzeigen Im Gespräch nähern sich Musikwissenschaftlerin Vio Musica und Dirigent Gregor Böttcher dem Werk des Abends: was die Komponist*innen bewegt hat, warum ihre Musik klingt, wie sie klingt, und was sie uns über die Jahrhunderte hinweg noch zu sagen hat. Das Orchester greift den Faden immer wieder auf und spielt einzelne Passagen live. Im Anschluss erklingt das Werk in seiner ganzen Gestalt. Auf Takt! ist ein Format von klassix, einer Initiative, die klassische Musik durch neue Formate zugänglich macht und Wege in ihre Welt eröffnet. Das Format ist darüber hinaus auch als eigenständiger Podcast verfügbar – überall dort, wo Podcasts zu finden sind, und mit vielen weiteren Themen rund um die klassische Musik. Vio Musica ist Musikwissenschaftlerin, Flötistin und Musikvermittlerin. Nach einem Flötenstudium in Frankfurt am Main und einem Masterstudium der Musikwissenschaft an",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert",
      "talk_reading"
    ],
    "musicGenres": [
      "classical"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "PODCAST-KONZERT"
    },
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "Im Gespräch"
    },
    {
      "head": "musicGenres",
      "tag": "classical",
      "excerpt": "klassischen Musik"
    }
  ]
}
```


</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-31301"></a>
## heimathafen-31301 — JEAN-MICHEL BLAIS

Group: `heimathafen:jean-michel-blais`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: rubric-boundary:operational-compounds.

Provenance: [official event](https://heimathafen-neukoelln.de/events/jean-michel-blais/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `add750fe2936424fedc779c967497661b456c91e5e4760343f74cdf82b298c64`.

### Supplied classification input

```json
{
  "title": "JEAN-MICHEL BLAIS",
  "description": "Mirador Tour",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-piano",
    "events_tag-minimal",
    "events_tag-neo-classical"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "classical"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "classical",
      "excerpt": "events_tag-neo-classical"
    }
  ]
}
```


</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="heimathafen-31375"></a>
## heimathafen-31375 — FLORENCE ROAD

Group: `heimathafen:florence-road`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: rubric-boundary:operational-compounds; stratified-sample:genre:indie_alternative; stratified-sample:genre:pop; stratified-sample:genre:rock; stratified-sample:venue:heimathafen.

Provenance: [official event](https://heimathafen-neukoelln.de/events/florence-road/); saved `agent-research/benchmark/live/feed-baselines/heimathafen-page-1.json`, SHA-256 `20f393cbeb8e59e3e2fbd5fab89a1f355bdfbb7f7d3a5d5cf7063bb55ead4bdf`; normalized input SHA-256 `dbd01600035d656ae367ba40f76690293e69c86c500dc2d56fbb7ab5e507374e`.

### Supplied classification input

```json
{
  "title": "FLORENCE ROAD",
  "description": "Live Konzert",
  "sourceLabels": [
    "events_cat-musik",
    "events_tag-konzert",
    "events_tag-alternative-rock",
    "events_tag-indie-rock",
    "events_tag-grunge-pop"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "rock",
      "indie_alternative",
      "pop"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "events_tag-konzert"
    },
    {
      "head": "musicGenres",
      "tag": "rock",
      "excerpt": "events_tag-alternative-rock"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "events_tag-alternative-rock"
    },
    {
      "head": "musicGenres",
      "tag": "pop",
      "excerpt": "events_tag-grunge-pop"
    }
  ]
}
```


</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-104"></a>
## kesselhaus-104 — Halloween in der Kulturbrauerei

Group: `kesselhaus:halloween-in-der-kulturbrauerei`; **legacy-test-exposed**, und, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:jev:event_types.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-P-TNJbhSxtb5kNsnin1); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `27cfb1f363f0988ca29976e4f3b1d608350d163804075c30ce01e6cb6ca94655`.

### Supplied classification input

```json
{
  "title": "Halloween in der Kulturbrauerei",
  "description": "",
  "sourceLabels": [
    "Party"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "club_night"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "club_night",
      "excerpt": "Party"
    }
  ]
}
```

- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["club_night"]. Artifact: `agent-research/benchmark/classification/results/jev/kesselhaus-104/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-108"></a>
## kesselhaus-108 — Most Wanted: Music

Group: `kesselhaus:most-wanted-music`; **legacy-test-exposed**, und, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:sonnet:event_types.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-P43SLzoIZLz7dSwgTF8); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `3378273482c0b43d98de796f2ed0c062d1752baeea2df97da6166eef70e8c02b`.

### Supplied classification input

```json
{
  "title": "Most Wanted: Music",
  "description": "listen to berlin-Award",
  "sourceLabels": [
    "Gala"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "other"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "other",
      "excerpt": "Gala"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/rules/kesselhaus-108/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/jev/kesselhaus-108/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-108/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-11"></a>
## kesselhaus-11 — Ellen Noir

Group: `kesselhaus:ellen-noir`; **legacy-test-exposed**, und, source_metadata. Fresh-held-out eligible: **no**.

Selection: stratified-sample:language:und; stratified-sample:type:club_night.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-Ou6nJxRWqQ-mv-J7eCN); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `e965e23d964d6983220d2b41c2fab48b2d2ea1295815e6399cc40625a87c8e62`.

### Supplied classification input

```json
{
  "title": "Ellen Noir",
  "description": "Aftershow-Party „Rave the Planet“",
  "sourceLabels": [
    "Party"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "club_night"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "club_night",
      "excerpt": "Party"
    }
  ]
}
```


</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-140"></a>
## kesselhaus-140 — Township Rebellion

Group: `kesselhaus:township-rebellion`; **legacy-test-exposed**, und, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:sonnet:event_types.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-OzkMcJcnoh3sPVOhK6j); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `345043464df3c1748db6cd831d65599485ecfc74db2219098d14d5eea2b70222`.

### Supplied classification input

```json
{
  "title": "Township Rebellion",
  "description": "",
  "sourceLabels": [
    "Party"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "club_night"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "club_night",
      "excerpt": "Party"
    }
  ]
}
```

- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["club_night"]. Artifact: `agent-research/benchmark/classification/results/jev/kesselhaus-140/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["club_night"]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-140/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-160"></a>
## kesselhaus-160 — TMBM

Group: `kesselhaus:tmbm`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:sonnet:music_genres; stratified-sample:genre:classical.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-Oy-44glPRK_4gBnBuaS); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `caaddaed1d591f52ae6ad0b125031280e35bd7e5b19a5ff44bde6944813ac416`.

### Supplied classification input

```json
{
  "title": "TMBM",
  "description": "New Classical Guitar",
  "sourceLabels": [
    "Konzert"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "classical"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Konzert"
    },
    {
      "head": "musicGenres",
      "tag": "classical",
      "excerpt": "Classical"
    }
  ]
}
```

- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/jev/kesselhaus-160/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, music_genres: predicted=[]; extra=[]; missing=["classical"]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-160/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-2"></a>
## kesselhaus-2 — Robert Gläser Power Trio

Group: `kesselhaus:robert-gl-ser-power-trio`; **legacy-development**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: stratified-sample:genre:jazz_blues.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-OxQ2CcmOsKlUFRkWPkb); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `9ea79218bf28e5efa656de23dabbe4d6c4780528cf406a235ba6393b380fe2a5`.

### Supplied classification input

```json
{
  "title": "Robert Gläser Power Trio",
  "description": "Speiches R&B Stage Blues, Rock, Soul",
  "sourceLabels": [
    "Konzert"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "rock",
      "rnb_soul",
      "jazz_blues"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Konzert"
    },
    {
      "head": "musicGenres",
      "tag": "rock",
      "excerpt": "Rock"
    },
    {
      "head": "musicGenres",
      "tag": "rnb_soul",
      "excerpt": "Soul"
    },
    {
      "head": "musicGenres",
      "tag": "jazz_blues",
      "excerpt": "Blues"
    }
  ]
}
```


</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-34"></a>
## kesselhaus-34 — Nobel-Popel: "Zebrastreifen"

Group: `kesselhaus:nobel-popel-zebrastreifen`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-OqpUT-XKuQdql0xZX1B); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `180b5b429ffb847ab27ca1698c8a44c0af0008692958bd37e5c04478e1375576`.

### Supplied classification input

```json
{
  "title": "Nobel-Popel: \"Zebrastreifen\"",
  "description": "Musiktheater für Kinder aus Berlin",
  "sourceLabels": [
    "Kinder"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "theatre_performance"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "theatre_performance",
      "excerpt": "Musiktheater"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["theatre_performance"]. Artifact: `agent-research/benchmark/classification/results/rules/kesselhaus-34/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-36"></a>
## kesselhaus-36 — SPOTLIGHTS: Die STREET COLLEGE Gala

Group: `kesselhaus:spotlights-die-street-college-gala`; **legacy-development**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:sonnet:event_types; stratified-sample:split:development.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-Ozk3vx74y4YIYT7foAr); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `13dc897f6f89ab2b8b488eccd014ad36fe6c330fa1ab32a7e895b651aae36944`.

### Supplied classification input

```json
{
  "title": "SPOTLIGHTS: Die STREET COLLEGE Gala",
  "description": "",
  "sourceLabels": [
    "Weitere"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "other"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "other",
      "excerpt": "Weitere"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/rules/kesselhaus-36/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/jev/kesselhaus-36/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-36/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-4"></a>
## kesselhaus-4 — 90er & 2000er Live

Group: `kesselhaus:90er-2000er-live`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: protocol-failure:sonnet:trial-2; stratified-sample:genre:unknown; stratified-sample:input-mode:source_metadata; stratified-sample:language:de; stratified-sample:split:test; stratified-sample:type:concert; stratified-sample:venue:kesselhaus.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-OoyesG1vJBoBNvJzUAt); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `f75889f9685e9de5873854c03530a6b8f0714bf03bca04c67f7d2e6550d937e8`.

### Supplied classification input

```json
{
  "title": "90er & 2000er Live",
  "description": "Open Air 2026 mit Oli. P, Rednex, Captain Hollywood Project uvm.",
  "sourceLabels": [
    "Konzert"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Konzert"
    }
  ]
}
```

- sonnet, protocol-failure, test, trial 2, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-4/trial-2.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-46"></a>
## kesselhaus-46 — Die Improvisionäre

Group: `kesselhaus:die-improvision-re`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:sonnet:event_types; rubric-boundary:humour-vs-stage.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-OrmNOw3xqbqVIhpBcHO); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `11f98e747341595171754ec36a2a24bba72b9c949fe5caf49448acef8744b498`.

### Supplied classification input

```json
{
  "title": "Die Improvisionäre",
  "description": "Die beste Impro-Show der Welt",
  "sourceLabels": [
    "Theater"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "theatre_performance"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "theatre_performance",
      "excerpt": "Theater"
    }
  ]
}
```

- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=["comedy","theatre_performance"]; extra=["comedy"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-46/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-63"></a>
## kesselhaus-63 — GrooveJet 003 – Next Flight

Group: `kesselhaus:groovejet-003-next-flight`; **legacy-test-exposed**, und, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:sonnet:event_types; legacy-primary-mismatch:sonnet:music_genres; protocol-failure:sonnet:trial-1.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-P-OB5z8nJCQaNQJgx3l); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `d2c1b011bb2560d2f6b140e1dca79503bd78d356b420ee35c3e21792bcafe246`.

### Supplied classification input

```json
{
  "title": "GrooveJet 003 – Next Flight",
  "description": "House und Nu-Disco",
  "sourceLabels": [
    "Party"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "club_night"
    ],
    "musicGenres": [
      "electronic"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "club_night",
      "excerpt": "Party"
    },
    {
      "head": "musicGenres",
      "tag": "electronic",
      "excerpt": "House"
    }
  ]
}
```

- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["club_night"]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-63/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, music_genres: predicted=[]; extra=[]; missing=["electronic"]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-63/trial-1.json` (hash in manifest).
- sonnet, protocol-failure, test, trial 1, protocol: predicted=[]; extra=[]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-63/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-75"></a>
## kesselhaus-75 — Till Reiners' Happy Hour

Group: `kesselhaus:till-reiners-happy-hour`; **legacy-development**, und, source_metadata. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:jev:event_types.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-P0vRhpzPRvorj7XFX9G); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `add80b27650fb11381ddacbcf9b035daaae9d1228bf6bc580d516cb80869dca1`.

### Supplied classification input

```json
{
  "title": "Till Reiners' Happy Hour",
  "description": "",
  "sourceLabels": [
    "Comedy"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "comedy"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "comedy",
      "excerpt": "Comedy"
    }
  ]
}
```

- jev, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["comedy"]. Artifact: `agent-research/benchmark/classification/results/jev/kesselhaus-75/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-78"></a>
## kesselhaus-78 — OkSoberfest – Das alkoholfreie Festival in Berlin

Group: `kesselhaus:oksoberfest-das-alkoholfreie-festival-in-berlin`; **legacy-test-exposed**, de, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:sonnet:event_types; rubric-boundary:party-and-other; stratified-sample:type:other.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-OzGUm8gXzUGdOxhUCt0); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `ea1baf3fa8d78b7f075ca493750970967cec575032afabfdecada5cc5c5579fa`.

### Supplied classification input

```json
{
  "title": "OkSoberfest – Das alkoholfreie Festival in Berlin",
  "description": "Festival",
  "sourceLabels": [
    "Weitere"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "other"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "other",
      "excerpt": "Weitere"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/rules/kesselhaus-78/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/jev/kesselhaus-78/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["other"]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-78/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="kesselhaus-86"></a>
## kesselhaus-86 — Kream

Group: `kesselhaus:kream`; **legacy-test-exposed**, und, source_metadata. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:sonnet:event_types.

Provenance: [official event](https://www.kesselhaus.net/de/calendar/-P-EHtPAnTmObcGFoFWu); saved `agent-research/benchmark/live/snapshots/kesselhaus.html`, SHA-256 `b324e157306b1ac03246c30714c4df4fec77dd9558923e979d54ff889bd1c00f`; normalized input SHA-256 `5589aee0c7ee986f66b8638d4551deeffd356ef0bd6c7eb86298ec048a6798e2`.

### Supplied classification input

```json
{
  "title": "Kream",
  "description": "",
  "sourceLabels": [
    "Party"
  ]
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "club_night"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "club_night",
      "excerpt": "Party"
    }
  ]
}
```

- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["club_night"]. Artifact: `agent-research/benchmark/classification/results/jev/kesselhaus-86/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["club_night"]. Artifact: `agent-research/benchmark/classification/results/sonnet/kesselhaus-86/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="schokoladen-7882"></a>
## schokoladen-7882 — Pyro One (Hip Hop, Berlin - Rec-Release-Show) + KET (Hip Hop, Köln)

Group: `schokoladen:pyro-one-hip-hop-berlin-rec-release-show-ket-hip-hop-k-ln`; **legacy-test-exposed**, de, description_only. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://www.schokoladen-mitte.de/#e20261112); saved `agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json`, SHA-256 `0484c946f5333345b2c320cd82a5f40908da5c449059ecb206da5d054b26d86f`; normalized input SHA-256 `eb71ca85dde02157baf923880ac8f4a015f9ddab935d265346dda28610208166`.

### Supplied classification input

```json
{
  "title": "Pyro One (Hip Hop, Berlin - Rec-Release-Show) + KET (Hip Hop, Köln)",
  "description": "[Verlegt vom 26.03. auf den 12.11.26 - Tickets behalten ihre Gültigkeit] Pyro One (Hip Hop, Berlin - Rec-Release-Show) https://pyroone.bandcamp.com KET (Hip Hop, Köln) https://kzudemet.bandcamp.com doors 19:00 - show 20:00 Tickets: https://vvk.link/47n61n4 --------------------------------------------- Pyro One ist eine Nervensäge. Direkt, oft",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "hip_hop"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "doors 19:00 - show 20:00"
    },
    {
      "head": "musicGenres",
      "tag": "hip_hop",
      "excerpt": "Hip Hop"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-7882/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="schokoladen-7898"></a>
## schokoladen-7898 — I Love You Honey Bunny (indie-rock, cz) + ILA (alternative/indie, be)

Group: `schokoladen:i-love-you-honey-bunny-indie-rock-cz-ila-alternative-indie-be`; **legacy-development**, en, description_only. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:archived-lexical-rules:music_genres.

Provenance: [official event](https://www.schokoladen-mitte.de/#e20261116); saved `agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json`, SHA-256 `0484c946f5333345b2c320cd82a5f40908da5c449059ecb206da5d054b26d86f`; normalized input SHA-256 `aba451a3ccd664659c5a5e305fd6dd9bcd383e3d64ee4f0f0783444d9e449188`.

### Supplied classification input

```json
{
  "title": "I Love You Honey Bunny (indie-rock, cz) + ILA (alternative/indie, be)",
  "description": "I LOVE YOU HONEY BUNNY is an indie-pop/rock band from Prague, Czech Republic. They have already performed over 400 shows, successfully touring across Europe and Canada, as well as major festivals like Sziget, Rock For People, and Colours of Ostrava. They have also opened for bands such as Alt-J, The Temper Trap, De Staat, Rare Americans,",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "rock",
      "indie_alternative",
      "pop"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "I Love You Honey Bunny (indie-rock, cz) + ILA (alternative/indie, be)"
    },
    {
      "head": "musicGenres",
      "tag": "rock",
      "excerpt": "indie-pop/rock"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "indie-pop/rock"
    },
    {
      "head": "musicGenres",
      "tag": "pop",
      "excerpt": "indie-pop/rock"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-7898/trial-1.json` (hash in manifest).
- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, music_genres: predicted=["rock","indie_alternative","pop","hip_hop"]; extra=["hip_hop"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-7898/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="schokoladen-7939"></a>
## schokoladen-7939 — THANK (Noise-Rock, Leeds) + LVFT (Noise-Rock/Post-Punk, Bln)

Group: `schokoladen:thank-noise-rock-leeds-lvft-noise-rock-post-punk-bln`; **legacy-development**, en, description_only. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:event_types.

Provenance: [official event](https://www.schokoladen-mitte.de/#e20261020); saved `agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json`, SHA-256 `0484c946f5333345b2c320cd82a5f40908da5c449059ecb206da5d054b26d86f`; normalized input SHA-256 `f301b7aef10f1221ea2cde885c7781d4646e3d9064f8fe7fc7b1c8f531faa553`.

### Supplied classification input

```json
{
  "title": "THANK (Noise-Rock, Leeds) + LVFT (Noise-Rock/Post-Punk, Bln)",
  "description": "Thank (Noise-Rock, Leeds) https://thankleeds.bandcamp.com https://www.youtube.com/@thankleeds LVFT (Noise-Rock/Post-Punk, Bln) https://berlinerlvft.bandcamp.com Tickets: https://vvk.link/4gdxx68 ---------------------------------------------------- The Rock Band Thank From Leeds first emerged in 2016 from the scene surrounding CHUNK, their city’s",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "rock",
      "punk_hardcore"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "THANK (Noise-Rock, Leeds) + LVFT (Noise-Rock/Post-Punk, Bln)"
    },
    {
      "head": "musicGenres",
      "tag": "rock",
      "excerpt": "Noise-Rock"
    },
    {
      "head": "musicGenres",
      "tag": "punk_hardcore",
      "excerpt": "Post-Punk"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-7939/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="schokoladen-7955"></a>
## schokoladen-7955 — Versacer (indie-pop, bln) & Apollo Online (indie/pop)

Group: `schokoladen:versacer-indie-pop-bln-apollo-online-indie-pop`; **legacy-development**, de, description_only. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:jev:event_types.

Provenance: [official event](https://www.schokoladen-mitte.de/#e20261022); saved `agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json`, SHA-256 `0484c946f5333345b2c320cd82a5f40908da5c449059ecb206da5d054b26d86f`; normalized input SHA-256 `e7217c42a3523887444481915beb81fcef46c8cbdb1313f4e8e2c5a8a1af97d6`.

### Supplied classification input

```json
{
  "title": "Versacer (indie-pop, bln) & Apollo Online (indie/pop)",
  "description": "Seit 2020 vereinen Julian Knobloch-Krippner, Marlene Knobloch, Lasse Altmark und Jeremias Otto ihre kreativen Kräfte als VERSACER . Ihr Sound bewegt sich gekonnt zwischen Indiepop, 80s-Jangle und modernem Pop - tanzbar, modern und inspiriert von Metropolen wie New York und Manchester, während alle Vier in allen Gegenden Deutschlands verteilt leben. Ihre Songs sind ein Spiegel der Zeit, sie",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "indie_alternative",
      "pop"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Versacer (indie-pop, bln) & Apollo Online (indie/pop)"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "indie-pop"
    },
    {
      "head": "musicGenres",
      "tag": "pop",
      "excerpt": "indie-pop"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-7955/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/jev/schokoladen-7955/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="schokoladen-7971"></a>
## schokoladen-7971 — Edging (post-punk, chicago) + Jazz (post-punk, halle)

Group: `schokoladen:edging-post-punk-chicago-jazz-post-punk-halle`; **legacy-development**, en, description_only. Fresh-held-out eligible: **no**.

Selection: legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:archived-lexical-rules:music_genres; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:jev:music_genres; legacy-primary-mismatch:sonnet:music_genres; rubric-boundary:subject-reputation-band-name.

Provenance: [official event](https://www.schokoladen-mitte.de/#e20261110); saved `agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json`, SHA-256 `0484c946f5333345b2c320cd82a5f40908da5c449059ecb206da5d054b26d86f`; normalized input SHA-256 `289fe9c8fecb4ffc0752a7a275b1f7362e64db36c4bee3ddb332e9e8796ef9b3`.

### Supplied classification input

```json
{
  "title": "Edging (post-punk, chicago) + Jazz (post-punk, halle)",
  "description": "Punk rockers EDGING come armed with crushing riffs, searing sax, and unapologetic queer chaos. Their music encompasses the mess that is modern life, resulting in an eruption of sound and sweat that borders on a religious experience. Edging is a Chicago five-piece that proves good sax and hardcore punk are a match made in basement. Since being on",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "rock",
      "punk_hardcore"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Edging (post-punk, chicago) + Jazz (post-punk, halle)"
    },
    {
      "head": "musicGenres",
      "tag": "rock",
      "excerpt": "Punk rockers"
    },
    {
      "head": "musicGenres",
      "tag": "punk_hardcore",
      "excerpt": "hardcore punk"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-7971/trial-1.json` (hash in manifest).
- archived-lexical-rules, legacy-primary-mismatch, development, trial 1, music_genres: predicted=["jazz_blues","punk_hardcore"]; extra=["jazz_blues"]; missing=["rock"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-7971/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, development, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/jev/schokoladen-7971/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, development, trial 1, music_genres: predicted=["rock","jazz_blues","punk_hardcore"]; extra=["jazz_blues"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/jev/schokoladen-7971/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, development, trial 1, music_genres: predicted=["punk_hardcore"]; extra=[]; missing=["rock"]. Artifact: `agent-research/benchmark/classification/results/sonnet/schokoladen-7971/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="schokoladen-7998"></a>
## schokoladen-7998 — Shaki Tavi (exp indie-rock/shoegaze, us)

Group: `schokoladen:shaki-tavi-exp-indie-rock-shoegaze-us`; **legacy-test-exposed**, en, description_only. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:jev:event_types.

Provenance: [official event](https://www.schokoladen-mitte.de/#e20261109); saved `agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json`, SHA-256 `0484c946f5333345b2c320cd82a5f40908da5c449059ecb206da5d054b26d86f`; normalized input SHA-256 `78771b88756e9fe20a9e0e8c432bbb8ae3025de5fde045a7d18ef10a835dcc6b`.

### Supplied classification input

```json
{
  "title": "Shaki Tavi (exp indie-rock/shoegaze, us)",
  "description": "SHAKI TAVI / Minor Slip is the Felte debut from Shaki Tavi , the main project of Oklahoma-born, LA-based DIY lifer Leon Manson. Centered on squalls of fuzzed-out guitars, overdriven drums, and Manson’s harmonized baritone, its eight songs are",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "rock",
      "indie_alternative"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Shaki Tavi (exp indie-rock/shoegaze, us)"
    },
    {
      "head": "musicGenres",
      "tag": "rock",
      "excerpt": "indie-rock"
    },
    {
      "head": "musicGenres",
      "tag": "indie_alternative",
      "excerpt": "indie-rock"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-7998/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/jev/schokoladen-7998/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="schokoladen-8004"></a>
## schokoladen-8004 — "Negativ-dekadente" Jugendkulturen der DDR in Fanzines

Group: `schokoladen:negativ-dekadente-jugendkulturen-der-ddr-in-fanzines`; **legacy-test-exposed**, de, description_only. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:archived-lexical-rules:music_genres; legacy-primary-mismatch:jev:music_genres; rubric-boundary:subject-reputation-band-name; stratified-sample:input-mode:description_only; stratified-sample:venue:schokoladen.

Provenance: [official event](https://www.schokoladen-mitte.de/#e20261018); saved `agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json`, SHA-256 `0484c946f5333345b2c320cd82a5f40908da5c449059ecb206da5d054b26d86f`; normalized input SHA-256 `bd3785655cd3972d46e75b455e9e75508390ace13d0c2a26440da57fd813efd2`.

### Supplied classification input

```json
{
  "title": "\"Negativ-dekadente\" Jugendkulturen der DDR in Fanzines",
  "description": "\"Ob Punks, Skinheads, Heavy-Metal-Fans oder Gothics: Mitglieder der vermeintlich „negativ-dekadenten\" Jugend- und Subkulturen in der DDR waren es gewohnt, dass der SED-Staat sie und ihre Ausdrucksformen massiv unterdrückte. Auch die Produktion von eigenen Fanzines war kaum möglich, weshalb Fanzines aus dem Westen den Szenen immer wieder als Sprachrohr dienten. Erst in den letzten Jahren der DDR und in der Nachwendezeit entstanden auch in Ostdeutschland eigene Fanzines und Zeitschriften. Im Rahmen des Projekts SPUR hat das Archiv der Jugendkulturen seine Fanzinesammlung systematisch nach solchen Zeugnissen durchforscht und Hunderte Quellen zusammengetragen. Der Pophistoriker Florian Völker stellt die daraus entstandene Quellenedition vor und liest ausgewählte Beiträge. Die Texte geben unmittelbare Einblicke in die damaligen Ereignisse – und zeigen, wie die Beteiligten sich selbst, ihre Szenen und ihre Zeit wahrnahmen.\" Hier die digitale Version zum download: https://zdbooks.de/ Der Eintritt ist frei, aber wir freuen uns natürlich über eine Spende :) ",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "talk_reading"
    ],
    "musicGenres": []
  },
  "unknownHeads": [
    "musicGenres"
  ],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "talk_reading",
      "excerpt": "liest ausgewählte Beiträge"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["talk_reading"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-8004/trial-1.json` (hash in manifest).
- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["metal"]; extra=["metal"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-8004/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["punk_hardcore","metal"]; extra=["punk_hardcore","metal"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/jev/schokoladen-8004/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="schokoladen-8016"></a>
## schokoladen-8016 — Marcel (noisy Pot-Pourri/Post-Punk from Brussel) + Jetzt werd ich dumm (noisy Post-HC/Instrumental, Berlin)

Group: `schokoladen:marcel-noisy-pot-pourri-post-punk-from-brussel-jetzt-werd-ich-dumm-noisy-post-hc-instrumental-berlin`; **legacy-test-exposed**, en, description_only. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:jev:event_types; legacy-primary-mismatch:jev:music_genres; rubric-boundary:operational-compounds.

Provenance: [official event](https://www.schokoladen-mitte.de/#e20261026); saved `agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json`, SHA-256 `0484c946f5333345b2c320cd82a5f40908da5c449059ecb206da5d054b26d86f`; normalized input SHA-256 `cf4443b4ddb99d8fbc53e87695d64252dee6ec579a31c12656d1141e7dc22204`.

### Supplied classification input

```json
{
  "title": "Marcel (noisy Pot-Pourri/Post-Punk from Brussel) + Jetzt werd ich dumm (noisy Post-HC/Instrumental, Berlin)",
  "description": "marcel (noisy pot-pourri/post-punk from Brussel) https://vive-marcel.bandcamp.com https://www.youtube.com/@vive.marcel + Jetzt werd ich dumm (noisy Post-HC/Instrumental, Berlin) https://jetztwerdichdumm.bandcamp.com Tickets: https://vvk.link/4njsr9s In June 2023, marcel served up a charivari of chaos and upheaval, an incoherent and bestial",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "punk_hardcore"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "Marcel (noisy Pot-Pourri/Post-Punk from Brussel) + Jetzt werd ich dumm (noisy Post-HC/Instrumental, Berlin)"
    },
    {
      "head": "musicGenres",
      "tag": "punk_hardcore",
      "excerpt": "Post-Punk"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-8016/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/jev/schokoladen-8016/trial-1.json` (hash in manifest).
- jev, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["rock","punk_hardcore"]; extra=["rock"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/jev/schokoladen-8016/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="schokoladen-8037"></a>
## schokoladen-8037 — Los Sara Fontán (post rock, experimental; Calonge) + Franna (experimental song; Berlin)

Group: `schokoladen:los-sara-font-n-post-rock-experimental-calonge-franna-experimental-song-berlin`; **legacy-test-exposed**, en, description_only. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; rubric-boundary:operational-compounds.

Provenance: [official event](https://www.schokoladen-mitte.de/#e20261105); saved `agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json`, SHA-256 `0484c946f5333345b2c320cd82a5f40908da5c449059ecb206da5d054b26d86f`; normalized input SHA-256 `f287a0aa241f2c1d53ff675e39f2f963bfa1476504050d1dd9b5e8667b1fc1bd`.

### Supplied classification input

```json
{
  "title": "Los Sara Fontán (post rock, experimental; Calonge) + Franna (experimental song; Berlin)",
  "description": "Los Sara Fontán (post rock, experimental; Calonge) https://sarafontan.com https://lossarafontan.bandcamp.com https://www.youtube.com/channel/UCOpE1-NsQP7ajty3Kbxha8A Franna (experimental song; Berlin) https://www.instagram.com/franna.franna/ doors 19:00 - show 20:00 Tickets: https://vvk.link/4ocm4y8 Los Sara Fontan",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "rock"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "doors 19:00 - show 20:00"
    },
    {
      "head": "musicGenres",
      "tag": "rock",
      "excerpt": "post rock"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-8037/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

<a id="schokoladen-8038"></a>
## schokoladen-8038 — FLIGHTMODE w/ KWASI, JUSS MILLS & WILDFLOWERS live

Group: `schokoladen:flightmode-w-kwasi-juss-mills-wildflowers-live`; **legacy-test-exposed**, de, description_only. Fresh-held-out eligible: **no**.

Selection: archived-held-out-error; legacy-primary-mismatch:archived-lexical-rules:event_types; legacy-primary-mismatch:archived-lexical-rules:music_genres; legacy-primary-mismatch:sonnet:music_genres; rubric-boundary:advertised-mixed-programme.

Provenance: [official event](https://www.schokoladen-mitte.de/#e20261113); saved `agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json`, SHA-256 `0484c946f5333345b2c320cd82a5f40908da5c449059ecb206da5d054b26d86f`; normalized input SHA-256 `6807f34e51eb57f750f4ce31326876284fd2bbd5dd2ac112e58f89f814f3a4b2`.

### Supplied classification input

```json
{
  "title": "FLIGHTMODE w/ KWASI, JUSS MILLS & WILDFLOWERS live",
  "description": "𝐅𝐋𝐈𝐆𝐇𝐓𝐌𝐎𝐃𝐄 ~ Wir vertreiben selbst am Freitag den 13.11. alles Unglück & Pech und feiern mit unseren favorite berlin underground live acts einen cozy funky abend in se heart of Mitte im Schokoladen ~ ~ KWASI bringt uns einen safen Start mit warmen flows zu persönlichen Themen, nie zu weit weg von conscious Hiphop roots und mit einer gesunden Mischung aus Jazz, Soul & RnB Mit JUSS MILLS treibt es uns hoch in den Jetstream mit ihrer intensiven Präsenz zwischen selbstbewusster Self-Expression in unsicheren Zeiten, Alternative RnB und Spoken Word und einem ganz besonderen internationalem Flair durch ihre Roots in UK und divelfältigen",
  "sourceLabels": []
}
```

<details>
<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>

AI source-curated and AI-reviewed only, not human ground truth:

```json
{
  "tags": {
    "eventTypes": [
      "concert"
    ],
    "musicGenres": [
      "hip_hop",
      "rnb_soul",
      "jazz_blues"
    ]
  },
  "unknownHeads": [],
  "evidence": [
    {
      "head": "eventTypes",
      "tag": "concert",
      "excerpt": "live acts"
    },
    {
      "head": "musicGenres",
      "tag": "hip_hop",
      "excerpt": "Hiphop"
    },
    {
      "head": "musicGenres",
      "tag": "rnb_soul",
      "excerpt": "Soul & RnB"
    },
    {
      "head": "musicGenres",
      "tag": "jazz_blues",
      "excerpt": "Jazz"
    }
  ]
}
```

- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, event_types: predicted=[]; extra=[]; missing=["concert"]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-8038/trial-1.json` (hash in manifest).
- archived-lexical-rules, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["indie_alternative","hip_hop","rnb_soul","jazz_blues"]; extra=["indie_alternative"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/rules/schokoladen-8038/trial-1.json` (hash in manifest).
- sonnet, legacy-primary-mismatch, test, trial 1, music_genres: predicted=["indie_alternative","hip_hop","rnb_soul","jazz_blues"]; extra=["indie_alternative"]; missing=[]. Artifact: `agent-research/benchmark/classification/results/sonnet/schokoladen-8038/trial-1.json` (hash in manifest).

</details>

**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.

## Limits and remaining gates

Convenience sample: Heimathafen83, Kesselhaus20, Schokoladen10, Cassiopeia7. Legacy splits36/84; 30 description-only ablations, 10 natural text-led cases; rare labels and English inputs are sparse. Development has no hip-hop positive and only one classical/metal positive. No dedicated unknown-type gold examples exist. Stratification is purposive coverage, not a representative Berlin accuracy estimate. New human adjudications are post-pilot exposed review data, never retroactively unbiased held-out results. Source rollout may retain unresolved classifications; the paid fallback remains default closed.
