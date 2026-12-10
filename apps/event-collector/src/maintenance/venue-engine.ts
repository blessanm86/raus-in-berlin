import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolveBerlinCivilTime } from '@raus-in-berlin/events';
import { venueParsingHelpers, type VenueHelpers } from '../parsing/venue-helpers.js';
import { coverageGate } from '../sources/coverage-gate.js';
import { canonical, digest } from './venue-data.js';
import {
  MAX_VENUE_GRAPH_BYTES,
  MAX_VENUE_RESPONSE_BYTES,
  ZIG_ZAG_RESPONSE_LIMIT,
} from './venue-response-limit.js';
import { buildVenueObservation } from './venue-row.js';
export const VENUE_ENGINE_SOURCE = String.raw`async function drive(config, transition, get, hash, parsing, coverageGate, buildObservation) {
 // The embedded graph driver runs from the read-only stage; the installed runtime passes the same factory's result.
 if(!parsing){
   const {venueParsingHelpers}=await import('./venue-parsing/venue-helpers.js');
   const {resolveBerlinCivilTime}=await import('./venue-parsing/civil-time.js');
   parsing=venueParsingHelpers(resolveBerlinCivilTime);
   ({coverageGate}=await import('./venue-engine/sources/coverage-gate.js'));
   ({buildVenueObservation:buildObservation}=await import('./venue-engine/maintenance/venue-row.js'));
 }
 const freeze=value=>{if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
 const {source,scope,runId,referenceTime,previous,contract,format,registeredLocations=[]}=freeze(JSON.parse(JSON.stringify(config)));
 const maxResponseBytes=source.id===${JSON.stringify(ZIG_ZAG_RESPONSE_LIMIT.sourceId)}?${ZIG_ZAG_RESPONSE_LIMIT.bytes}:${MAX_VENUE_RESPONSE_BYTES};
 const rowFacts=format==='row-facts-v2';
 const previousRows=new Map(rowFacts&&previous?.sourceId===source.id&&previous.status==='success'?previous.observations.map(o=>[o.identity.occurrenceKey,o]):[]);
 const stable=value=>value===null||typeof value!=='object'?JSON.stringify(value):Array.isArray(value)?'['+value.map(stable).join(',')+']':'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stable(value[k])).join(',')+'}';
 const byteSize=text=>{let n=0;for(const c of text){const v=c.codePointAt(0);n+=v<=127?1:v<=2047?2:v<=65535?3:4;}return n;};
 const checkedUrl=(value,base)=>{const url=new URL(value,base);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.port||!source.allowedHosts.includes(url.hostname)||[...url.searchParams.keys()].some(k=>/^(token|access_token|api[_-]?key|authorization|password|secret|signature)$/i.test(k)))throw Error('discovery-url-policy');url.hash='';return url.href;};
 const queue=source.entryUrls.map(url=>({url:checkedUrl(url),kind:'page',representation:contract.entryRepresentation,reason:null,ancestors:[]}));
 const queued=new Map(queue.map(q=>[q.url,q.kind]));
 const edges=new Map(),captured=new Set();
 const capturedEvidence=new Map();
 const mergeEvidence=(a,b)=>[...new Map([...a,...b].map(e=>[stable(e),e])).values()];
 const reaches=(from,to,seen=new Set())=>{if(from===to)return true;if(seen.has(from))return false;seen.add(from);return [...(edges.get(from)||[])].some(next=>reaches(next,to,seen));};
 let state=JSON.parse(JSON.stringify(contract.initialState)),termination='unknown',duplicates=0,wireAttempts=0,receivedBytes=0;
 const observations=new Map(), ids=new Set(),visited=[],requests=[],proofs=[],empty=[],locations=new Set(),diagnostics=[],bodies=new Set();
 const warnings=[];
 const fail=(code,evidence=[])=>{diagnostics.push({code,message:code,evidence});};
 for(let index=0;index<queue.length;index++){
  const request=queue[index];if(requests.length>=source.maxRequests){termination='request-cap';fail('request-cap');break;}
  requests.push({url:request.url,kind:request.kind,representation:request.representation,reason:request.reason});
  let currentEvidence=null,responseSeen=false;
  try {
   const response=await get(request);responseSeen=true;wireAttempts+=response.attempts??1;currentEvidence={sourceId:source.id,runId,url:response.url,captureHash:response.captureHash,locator:'response',excerpt:null};if(wireAttempts>source.maxRequests)throw Error('request-cap');if(response.errorCode)throw Error(response.errorCode);
   const responseBytes=byteSize(response.body);
   if(responseBytes>maxResponseBytes)throw Error('response-size-limit');
   receivedBytes+=responseBytes;if(receivedBytes>${MAX_VENUE_GRAPH_BYTES})throw Error('source-body-budget');
   if(response.status!==200)throw Error('source-http-'+response.status);
   checkedUrl(response.url);
   if(hash(response.body)!==response.captureHash)throw Error('capture-hash-mismatch');
   if(request.kind!=='detail'&&bodies.has(response.captureHash))throw Error('repeated-page');
   if(request.kind!=='detail')bodies.add(response.captureHash);
   visited.push(request.url);captured.add(response.url+'|'+response.captureHash);
   const {fetchedAt,...legacyResponse}=response;
   const input=rowFacts
    ? {state,context:{source,scope,referenceTime,kind:request.kind},response:{url:response.url,status:response.status,contentType:response.contentType,body:response.body,safePaginationHeaders:response.safePaginationHeaders,fetchedAt}}
    : {state,context:{source,scope,runId,referenceTime,previous,kind:request.kind},response:legacyResponse};
   const emitted=await transition(freeze(JSON.parse(JSON.stringify(input))),Object.freeze({...parsing,sha256:text=>{if(typeof text!=='string'||byteSize(text)>${MAX_VENUE_RESPONSE_BYTES})throw Error('hash-input-limit');return hash(text);}}));
   const serialized=JSON.stringify(emitted);if(byteSize(serialized)>8388608)throw Error('transition-output-limit');const value=JSON.parse(serialized);
   if(!value||typeof value!=='object'||!('state' in value)||!value.page||byteSize(JSON.stringify(value.state))>contract.stateBytes)throw Error('transition-state-invalid');
   state=JSON.parse(JSON.stringify(value.state));const page=value.page;
   const rows=rowFacts?page.rows:page.observations;
   if(!Array.isArray(rows)||(rowFacts&&Object.hasOwn(page,'observations'))||!Array.isArray(page.links)||!Array.isArray(page.locationIds)||typeof page.evidenceLocator!=='string'||!page.evidenceLocator.trim()||page.hydrationMatched!==true||page.scopeProven!==true||typeof page.emptyEvidence!=='boolean'||![null,'source-end','explicit-empty'].includes(page.termination))throw Error('transition-page-invalid');
   const ref={sourceId:source.id,runId,url:response.url,captureHash:response.captureHash,locator:page.evidenceLocator,excerpt:null};
   if(rowFacts&&page.nonEventLocators!==undefined){
    const locators=page.nonEventLocators;
    if(request.kind==='detail'||!Array.isArray(locators)||locators.some(locator=>typeof locator!=='string'||!locator.trim()))throw Error('transition-page-invalid');
    for(const locator of new Set(locators))warnings.push({code:'non-event-block-skipped',message:'Standalone non-event block skipped',evidence:[{...ref,locator}]});
   }
   if(page.termination==='explicit-empty'&&(rows.length||!page.emptyEvidence))throw Error('empty-proof-invalid');
   if(rowFacts&&page.detailStartedAt!==undefined){
    const start=Date.parse(page.detailStartedAt);
    if(request.kind!=='detail'||rows.length||page.links.length||page.termination!==null||page.emptyEvidence||scope.kind!=='date-bounded'||scope.from===null||typeof page.detailStartedAt!=='string'||!(start<=Date.parse(fetchedAt))||new Date(start).toISOString()!==page.detailStartedAt)throw Error('detail-start-proof-invalid');
   }else if(request.kind==='detail'&&!rows.length)throw Error('required-detail-empty');
   for(const id of page.locationIds){if(!source.servedLocationIds.includes(id))throw Error('unexpected-room');locations.add(id);}
   for(let index=0;index<rows.length;index++){
    const row=rows[index];
    const item=rowFacts?buildObservation(row,{source,scope,evidence:ref,referenceTime,previous:previousRows,locations:registeredLocations,index:index+1,warnings,capturedEvidence},parsing.resolveBerlinCivilTime,hash,stable):row;
    if(rowFacts&&item===null)continue;
    if(!rowFacts&&(item.identity?.sourceId!==source.id||!Array.isArray(item.facts?.locationIds)||item.facts.locationIds.some(id=>!source.servedLocationIds.includes(id))||!Array.isArray(item.evidence)||!item.evidence.some(e=>e.captureHash===response.captureHash&&e.url===response.url)||[...item.evidence,...(item.facts.notices||[]).flatMap(n=>n.evidence)].some(e=>e.sourceId!==source.id||e.runId!==runId||!captured.has(e.url+'|'+e.captureHash))))throw Error('observation-provenance');
    const old=observations.get(item.identity.occurrenceKey);
    if(old){if(old.id!==item.id||old.payloadHash!==item.payloadHash||(!rowFacts&&stable(old.facts)!==stable(item.facts)))throw Error('conflicting-occurrence');duplicates++;old.evidence=mergeEvidence(old.evidence,item.evidence);if(rowFacts)for(const [i,notice] of old.facts.notices.entries())notice.evidence=mergeEvidence(notice.evidence,item.facts.notices[i].evidence);continue;}
    if(ids.has(item.id))throw Error('duplicate-observation-id');ids.add(item.id);observations.set(item.identity.occurrenceKey,item);
   }
   let continuation=false;
   for(const link of page.links){
    if(!['page','month','detail'].includes(link.kind)||![null,'html','json'].includes(link.representation))throw Error('discovery-link-invalid');
    if(link.kind==='detail'&&!contract.detailTriggers.some(t=>t.id===link.reason))throw Error('detail-trigger-required');
    if(link.kind!=='detail'&&link.reason!==null)throw Error('unexpected-detail-reason');
    const url=checkedUrl(link.url,response.url);
    if(link.kind!=='detail'){continuation=true;if([...request.ancestors,request.url].includes(url)||reaches(url,request.url))throw Error('pagination-loop');const next=edges.get(request.url)||new Set();next.add(url);edges.set(request.url,next);}
    if(queued.has(url)){if(queued.get(url)!==link.kind)throw Error('inconsistent-page-kind');continue;}
    if(queue.length>=source.maxRequests)throw Error('discovery-cap');
    queued.set(url,link.kind);queue.push({...link,url,ancestors:[...request.ancestors,request.url]});
   }
   if(request.kind!=='detail'){
    if(!continuation&&!page.termination)throw Error('unproven-termination');
    if(continuation&&page.termination)throw Error('premature-termination');
    if(page.termination){termination=page.termination;proofs.push(ref);}
    if(page.emptyEvidence)empty.push(ref);
   }
   if(rowFacts){
    // Only completed responses can corroborate a later row. A URL with differing captures is ambiguous.
    if(!capturedEvidence.has(ref.url))capturedEvidence.set(ref.url,ref);
    else if(capturedEvidence.get(ref.url)?.captureHash!==ref.captureHash)capturedEvidence.set(ref.url,null);
   }
  }catch(error){if(!responseSeen)wireAttempts+=error?.sourceAttempts??1;termination='failed';fail(error instanceof Error?error.message:'transition-failed',currentEvidence?[currentEvidence]:[]);break;}
 }
 const rows=[...observations.values()].sort((a,b)=>a.identity.occurrenceKey<b.identity.occurrenceKey?-1:a.identity.occurrenceKey>b.identity.occurrenceKey?1:0);
 if(queued.size!==visited.length)fail('required-graph-incomplete');
 for(const warning of warnings)if(warning.code==='known-event-required-field-lost')diagnostics.push(warning);
 for(const {code,evidence,warning} of coverageGate({source,scope,referenceTime:Date.parse(referenceTime),previous,observations,locations,unprovenScope:proofs.length?null:'termination-proof-required',emptyProven:empty.length>0,fieldTiers:rowFacts})){
  if(warning)warnings.push({code,message:code,evidence});else fail(code,evidence);
 }
 const complete=diagnostics.length===0&&['source-end','explicit-empty'].includes(termination);
 diagnostics.push(...warnings.filter(w=>w.code!=='known-event-required-field-lost'));
 return {source:{schemaVersion:1,sourceId:source.id,adapterVersion:source.adapterVersion,runId,startedAt:referenceTime,finishedAt:referenceTime,requestedScope:scope,status:complete?'success':visited.length?'partial':'failed',scopeComplete:complete,scopeEvidence:complete?proofs:[],requestCount:wireAttempts,partitions:[{id:'source-programme',scope,locationIds:[...locations],complete,termination,terminationEvidence:proofs,visitedUrls:visited,publishedDateExtrema:{from:null,to:null},recordCount:rows.length,duplicateCount:duplicates,detailFailureCount:requests.filter(r=>r.kind==='detail'&&!visited.includes(r.url)).length,emptyEvidence:empty,warnings:diagnostics}],observations:rows,diagnostics},requests};
}`;
/** Only this fixed reviewed shared function is evaluated; unreviewed model source never reaches this function. */
const drive = new Function(`return (${VENUE_ENGINE_SOURCE})`)() as (
  config: unknown,
  transition: (input: unknown, helpers: VenueHelpers) => unknown,
  get: (request: {
    url: string;
    kind: string;
    representation: 'html' | 'json' | null;
    reason: string | null;
  }) => Promise<unknown>,
  hash: (text: string) => string,
  parsing: ReturnType<typeof venueParsingHelpers>,
  gate: typeof coverageGate,
  build: typeof buildVenueObservation,
) => Promise<unknown>;
const parsing = venueParsingHelpers(resolveBerlinCivilTime);
export const runVenueMachine = (
  config: Parameters<typeof drive>[0],
  transition: Parameters<typeof drive>[1],
  get: Parameters<typeof drive>[2],
  hash: Parameters<typeof drive>[3],
) => drive(config, transition, get, hash, parsing, coverageGate, buildVenueObservation);

const compiled = new URL(import.meta.url.endsWith('.ts') ? '../../dist/' : '../', import.meta.url);
function engineModules() {
  return [
    'maintenance/venue-row',
    'parsing/official-url',
    'sources/coverage-gate',
    'sources/critical-fields',
    'sources/field-diagnostics',
    'sources/transport',
  ].map((path) => ({ file: path + '.js', bytes: readFileSync(new URL(path + '.js', compiled)) }));
}
function engineHash(modules: ReturnType<typeof engineModules>) {
  return digest(
    canonical([
      digest(VENUE_ENGINE_SOURCE),
      ...modules.map(({ file, bytes }) => [file, digest(bytes)]),
    ]),
  );
}
export const venueEngineHash = () => engineHash(engineModules());
export async function stageVenueEngine(input: string, expected?: string) {
  const modules = engineModules();
  if (expected && engineHash(modules) !== expected) return false;
  const directory = join(input, 'venue-engine');
  await mkdir(directory, { mode: 0o755 });
  await writeFile(join(directory, 'package.json'), '{"type":"module"}', { mode: 0o444 });
  for (const { file, bytes } of modules) {
    const path = join(directory, file);
    await mkdir(dirname(path), { recursive: true, mode: 0o755 });
    await writeFile(path, bytes, { mode: 0o444 });
  }
  return true;
}
