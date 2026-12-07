#!/usr/bin/env python3
"""Read-only historical reference/current accepted evidence join; never a historical graph replay.
Usage: python3 .../milestone-historical-ledger.py /ABS/primary/repository /ABS/NEW-full.json [/ABS/NEW-compact.json /ABS/partial-proof.json]
Only the explicitly new output is written. No network, models or master mutations.
"""
import datetime, hashlib, json, pathlib, sys, urllib.parse
root=pathlib.Path(sys.argv[1]).resolve(); output=pathlib.Path(sys.argv[2]).resolve()
def load(p):return json.loads((root/p).read_bytes())
def binding(p):
 b=(root/p).read_bytes();return {'path':str(p),'bytes':len(b),'sha256':hashlib.sha256(b).hexdigest()}
reference='agent-research/benchmark/live/reference-events-adjudicated.json';ref=load(reference)
paths={
 'heimathafen':'.local/event-collector/acceptance/heimathafen-2026-10-24/heimathafen-replay-1792872339230-26f3900f/master.json',
 'schokoladen':'.local/event-collector/acceptance/schokoladen-2026-10-29/schokoladen-replay-1793287774257-a06ed7ef/master.json',
 'cassiopeia':'.local/event-collector/acceptance/cassiopeia-2026-10-27/cassiopeia-live-1793085490696-ef73674e/master.json',
 'pfefferberg':'.local/event-collector/acceptance/pfefferberg-2026-10-28/pfefferberg-replay-1793191243506-b316adec/master.json',
 'kesselhaus':'.local/event-collector/acceptance/kesselhaus-2026-10-28/kesselhaus-replay-1793198388985-645bb840/master.json'}
feed=load('agent-research/benchmark/live/feed-baselines/schokoladen-events.json')
raws=list((root/'agent-research/benchmark/live/runs/http-final/crawlee-http').glob('*/page-*/rendered.html'))
archive={p:(p.read_text(),hashlib.sha256(p.read_bytes()).hexdigest()) for p in raws}
# Original source body files are independently retained, not copied into this ledger.
cas={}
for family in paths:
 for p in (root/'.local/event-collector/acceptance'/next(x for x in paths[family].split('/') if x.startswith(family+'-'))/'captures/sha256').glob('*'):
  if p.is_file():cas[p.name]=p
# Some Heimathafen replay evidence uses the shared audit CAS.
for p in (root/'.local/event-collector/audit').glob('*/sha256/*'):
 if p.is_file():cas.setdefault(p.name,p)
REVIEWED_DIFFERENCES=[{'row': 'schokoladen:7', 'field': 'title', 'reference': 'Marcel (noisy Pot-Pourri/Post-Punk from Brussel) + Jetzt werd ich dumm (noisy Post-HC/Instrumental, Berlin)', 'accepted': 'Marcel (noisy Post-Punk from Brussel) + Jetzt werd ich dumm (noisy Jazz-Punk, Berlin)', 'disposition': 'dated-source-title-change'}, {'row': 'schokoladen:19', 'field': 'title', 'reference': 'Bial Hclap & Band (Nu Cumbia & global Bass) & Frieda (Neo-Mexican) & Yugo Taguchi (Reggae/Raggamuffin)', 'accepted': 'Bial Hclap & Band (nu cumbia & global bass) & Frieda (neo-mexican) & Yugo Taguchi (reggae/raggamuffin)', 'disposition': 'dated-source-title-change'}, {'row': 'schokoladen:25', 'field': 'title', 'reference': 'UltraNothing (post-punk / Luxembourg) +  Easily Distracted by Ducks (punkrock / Berlin)', 'accepted': 'UltraNothing (post-punk, luxembourg) + Easily Distracted by Ducks (punk-rock, bln)', 'disposition': 'dated-source-title-change'}, {'row': 'schokoladen:30', 'field': 'title', 'reference': 'ParkPunk (deutschpunk, Regensburg) + FCKSCHNTZL (punkrock, Bln)', 'accepted': 'ParkPunk (deutschpunk, regensburg) + FCKSCHNTZL (punk-rock, bln)', 'disposition': 'dated-source-title-change'}, {'row': 'schokoladen:31', 'field': 'title', 'reference': 'Awesome Scampis (ska- + pop-punk) + Buster Beat (Ska)', 'accepted': 'Awesome Scampis (ska- + pop-punk) + Buster Beat (ska)', 'disposition': 'dated-source-title-change'}, {'row': 'schokoladen:33', 'field': 'title', 'reference': 'Absteige [nndw] + Yakama [alternative/saarbrücken]', 'accepted': 'Absteige (nndw) + Yakama (alternative, saarbrücken)', 'disposition': 'dated-source-title-change'}, {'row': 'schokoladen:34', 'field': 'title', 'reference': 'Cherokee Death Cats (garage-pop/psych, swe) + Rooves (psych/post-rock, bln)', 'accepted': 'Obi Blanche X Kristina Tica (post-digital-punk) + Rooves (psych/post-rock, bln)', 'disposition': 'dated-source-title-change'}, {'row': 'schokoladen:35', 'field': 'title', 'reference': 'CAVA & APOLLO (Record Release Day 1)', 'accepted': 'CAVA (Record Release Day 1) & APOLLO', 'disposition': 'dated-source-title-change'}, {'row': 'schokoladen:36', 'field': 'title', 'reference': 'CAVA & Catch As Catch Can (Record Release Day 2)', 'accepted': 'CAVA (Record Release Day 2) & Catch As Catch Can', 'disposition': 'dated-source-title-change'}, {'row': 'kesselhaus:16', 'field': 'start_time', 'reference': '20:00', 'accepted': '19:00', 'disposition': 'dated-source-time-change'}, {'row': 'kesselhaus:17', 'field': 'title', 'reference': 'MasterPeace  - The Bob Dylan Project', 'accepted': 'MasterPeace - The Bob Dylan Project', 'disposition': 'whitespace-normalization'}, {'row': 'kesselhaus:22', 'field': 'start_time', 'reference': '20:00', 'accepted': '19:00', 'disposition': 'dated-source-time-change'}]
partial=None;partial_rows={}
if len(sys.argv)>4:
 partial_path=pathlib.Path(sys.argv[4]).resolve();partial=load(partial_path)
 assert partial['fullHistoricalGraphReplay'] is False and partial['networkRequests']==0 and partial['detailBodiesInvented']==0
 assert len(partial['rows'])==26
 for source in partial['sources']:assert binding(source['path'])==source,('partial input changed',source['path'])
 partial_rows={r['referenceRow']:r for r in partial['rows']};assert len(partial_rows)==26
rows=[];masters={};verified={}
for family,path in paths.items():
 before=binding(path);master=load(path);masters[family]={**before,'revision':master['revision']};observations=master['sourceOccurrences']
 for index,e in enumerate(ref['venues'][family]['events']):
  url=e['source_url']; date=e['date']; key=None
  if family=='heimathafen':
   key=e['occurrence_id'].split(':')[0]; matches=[o for o in observations if o['identity']['productionId']==key and o['facts']['schedule']['show'] and o['facts']['schedule']['show']['localDate']==date and (family!='heimathafen' or not e.get('start_time') or o['facts']['schedule']['show']['localTime'][:5]==e['start_time'])]
  elif family=='schokoladen':
   old=[f for f in feed if urllib.parse.urlsplit(f['source_url']).fragment==urllib.parse.urlsplit(url).fragment and f['date']==date];assert len(old)==1,(family,index,old);key=str(old[0]['source_feed_id']);matches=[o for o in observations if o['identity']['productionId']==key and o['facts']['schedule']['show'] and o['facts']['schedule']['show']['localDate']==date and (family!='heimathafen' or not e.get('start_time') or o['facts']['schedule']['show']['localTime'][:5]==e['start_time'])]
  elif family=='kesselhaus':
   key=url.rsplit('/',1)[-1];matches=[o for o in observations if o['identity']['nativePerformanceId']==key]
  elif family=='pfefferberg':
   key='eventdate:'+urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)['eventdate_id'][0];matches=[o for o in observations if o['identity']['nativePerformanceId']==key]
  else:
   key=url.replace('www.cassiopeia','cassiopeia');matches=[o for o in observations if o['detailUrl'].replace('www.cassiopeia','cassiopeia')==key and o['facts']['schedule']['show'] and o['facts']['schedule']['show']['localDate']==date]
  assert len(matches)<=1,(family,index,'ambiguous join');o=matches[0] if matches else None
  partition='future-maschinenhaus-only' if family=='kesselhaus' and e['room']=='Maschinenhaus' else 'milestone-1'
  established={k:e[k] for k in ['title','date','start_time','doors_time','room','status'] if e.get(k) not in [None,'']}
  changes=[];values=None;checks={};evidence=[]
  if o:
   f=o['facts'];show=f['schedule']['show'] or {};doors=f['schedule']['doors'] or {}
   values={'title':f['title'],'date':show.get('localDate'),'start_time':(show.get('localTime') or '')[:5] or None,'doors_time':(doors.get('localTime') or '')[:5] or None,'locationIds':f['locationIds'],'lifecycle':f['lifecycle'],'availability':f['availability'],'kind':f['kind'],'notices':[{k:v for k,v in n.items() if k!='evidence'} for n in f['notices']]}
   for k in ['title','date','start_time','doors_time']:
    if k not in established:continue
    equal=established[k]==values[k];checks[k]='equal' if equal else 'difference-requires-explicit-review'
    if not equal:
     approved=next((a for a in REVIEWED_DIFFERENCES if a['row']==f'{family}:{index}' and a['field']==k and a['reference']==established[k] and a['accepted']==values[k]),None)
     reason=approved['disposition'] if approved else 'UNREVIEWED'
     assert reason!='UNREVIEWED',(family,index,k,established[k],values[k]);changes.append({'field':k,'reference':established[k],'accepted':values[k],'disposition':reason})
   status=e.get('status')
   if status:
    ok=(values['availability']=='sold_out' if status=='sold_out' else any(n['kind']=='relocation' for n in f['notices']) if status=='relocated' else values['lifecycle']==status)
    assert ok,('status regression',family,index,status,values);checks['status']='positive-status-preserved'
   rooms={'Theatersaal':['location:pfefferberg-theatersaal'],'Schokoladen':['location:schokoladen'],'Cassiopeia':['location:cassiopeia'],'Saal':['location:heimathafen-saal'],'Studio':['location:heimathafen-studio'],'Kesselhaus':['location:kesselhaus'],'Maschinenhaus':['location:maschinenhaus'],'Kesselhaus & Maschinenhaus':['location:kesselhaus','location:maschinenhaus']}
   if e.get('room'):
    wanted=rooms[e['room']];prior=[loc for n in f['notices'] if n['kind']=='relocation' for loc in n['priorLocationIds']]
    assert set(wanted)<=set(values['locationIds']+prior),('room regression',family,index,wanted,values['locationIds'],prior)
    checks['room']='original-room-preserved-in-facts-or-positive-relocation-prior-evidence'
   for ev in o['evidence']:
    if ev in evidence:continue
    evidence.append(ev)
    sha=ev['captureHash']
    if sha not in verified:
     p=cas.get(sha);assert p is not None,('missing original capture',family,sha)
     b=p.read_bytes();assert hashlib.sha256(b).hexdigest()==sha;verified[sha]={'path':str(p.relative_to(root)),'bytes':len(b),'sha256':sha}
  # Archived listing is evidence of an original occurrence, not proof that all historical detail closure exists.
  archived=[]
  parsed=urllib.parse.urlsplit(url);relative=parsed.path+('?' + parsed.query if parsed.query else '')
  needles=[url,key,relative,e.get('occurrence_id')] if family!='heimathafen' else [url]
  for p,(text,sha) in archive.items():
   if p.parent.parent.name!=family:continue
   if any(n and n in text for n in needles):archived.append({'path':str(p.relative_to(root)),'sha256':sha,'locator':url,'interpretation':'listing contains original URL/native key; not a replay of complete historical details'})
  if family=='heimathafen':archived.append({'path':'agent-research/benchmark/live/feed-baselines/heimathafen-events.json','sha256':binding('agent-research/benchmark/live/feed-baselines/heimathafen-events.json')['sha256'],'locator':{'source_post_id':int(key),'date':date},'interpretation':'archived expanded feed fields; original row index is snapshot-local'})
  if family=='schokoladen':archived.append({'path':'agent-research/benchmark/live/feed-baselines/schokoladen-events.json','sha256':binding('agent-research/benchmark/live/feed-baselines/schokoladen-events.json')['sha256'],'locator':{'source_feed_id':int(key),'date':date},'interpretation':'archived feed row, joined with literal date; not immutable native performance ID'})
  rows.append({'referenceRow':f'{family}:{index}','family':family,'partition':partition,'reference':e,'establishedFields':established,'nullPolicy':'Unestablished null/blank fields are not negative source assertions.','joinKey':key,'disposition':'matched-dated-accepted-master' if o else 'rolled-off-dated-programme','sourceOccurrenceId':o['id'] if o else None,'acceptedFacts':values,'fieldChecks':checks,'reviewedDifferences':changes,'acceptedSourceEvidence':evidence,'historicalEvidence':archived,'historicalReplayPerformed':False,'historicalFieldProof':partial_rows.get(f'{family}:{index}')})
 assert binding(path)==before,('master changed while reading',path)
if partial:
 for row in rows:
  proof=row['historicalFieldProof']
  if row['disposition']=='rolled-off-dated-programme':
   assert proof is not None
   assert proof['referenceURL']==row['reference']['source_url'] and proof['joinKey']==row['joinKey']
   for field in proof['checkedPositiveFields']:assert proof['actual'][field]==row['establishedFields'][field]
  else:assert proof is None
counts={'original':len(rows),'milestone1':sum(r['partition']=='milestone-1' for r in rows),'futureMaschinenhaus':sum(r['partition']!='milestone-1' for r in rows),'milestone1Matched':sum(r['partition']=='milestone-1' and r['acceptedFacts'] is not None for r in rows),'milestone1RolledOff':sum(r['partition']=='milestone-1' and r['acceptedFacts'] is None for r in rows)}
assert counts=={'original':212,'milestone1':183,'futureMaschinenhaus':29,'milestone1Matched':157,'milestone1RolledOff':26},counts
result={'schemaVersion':1,'ticket':'BLE-62','verifiedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'kind':'historical-reference-to-dated-accepted-source-ledger','historicalReference':binding(reference),'historicalCaptureDate':ref['retrieved_at_utc'],'fullHistoricalGraphReplay':False,'historicalPartialReplay':({**binding(partial_path),'path':str(partial_path.relative_to(root))} if partial else None),'boundary':'Current matched records and archived listing/feed evidence are mapped individually. Rolled-off records are retained as historical references, not fabricated current failures or successful historical detail replays. Maschinenhaus-only source-family records are not a separately accepted provider.','counts':counts,'masters':masters,'verifiedOriginalCaptures':list(verified.values()),'rows':rows}
with output.open('x') as f:json.dump(result,f,ensure_ascii=False,indent=2);f.write('\n')
print(json.dumps({'path':str(output),'counts':counts,'verifiedOriginalCaptures':len(verified)}))
if len(sys.argv)>3:
 projection=pathlib.Path(sys.argv[3]).resolve()
 compact={k:result[k] for k in ['schemaVersion','ticket','verifiedAt','kind','historicalReference','historicalCaptureDate','fullHistoricalGraphReplay','historicalPartialReplay','boundary','counts','masters']}
 compact['fullLedger']={**binding(output),'path':str(output.relative_to(root))}
 compact['rows']=[{k:r[k] for k in ['referenceRow','family','partition','establishedFields','joinKey','disposition','sourceOccurrenceId','fieldChecks','reviewedDifferences','historicalEvidence','historicalReplayPerformed','historicalFieldProof']}|{'referenceURL':r['reference']['source_url'],'acceptedFacts':r['acceptedFacts'],'captureHashes':sorted(set(e['captureHash'] for e in r['acceptedSourceEvidence']))} for r in rows]
 with projection.open('x') as f:json.dump(compact,f,ensure_ascii=False,separators=(',',':'));f.write('\n')
