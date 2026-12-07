import {markSourceIncomplete} from '../../sources/incomplete.js';
import {classifyNotice,crawlLegacySource as crawlSource,type ParsedPageWithNotices as ParsedPage} from '../../parsing/notices.js';
import {bindSourceTransport} from '../../sources/bind-transport.js';
import {SourceOutcomeSchema,type SourceOutcome,type SourceDefinition,type ProviderAdapter,type RunId,type CollectionScope,type EvidenceRef,type Diagnostic} from '@raus-in-berlin/events';
import {gateLegacyProviders,optionalFieldLoss} from '../../parsing/event-rows.js';
import {startedDuringDetail} from '../../sources/legacy-detail.js';
import {SourceError,type SourceTransport,type SourceResult} from '../../sources/transport.js';
import {providerStageSync,type ProviderSignals} from '../../observability/signals.js';
import {tempodromRegistry,PROGRAMME,VERSION} from './definition.js';
import {attr,cls,find,one,tag,clean,document,detailURL,primaryLink,official,fail} from './html.js';
import {structured,parseDetail,civil,decodeText,payload,type Card,type Claim,type Related,unknownClock} from './normalize.js';
export interface TempodromServices {transport:Pick<SourceTransport,'get'>;clock:()=>string;referenceTime?:string;signal?:AbortSignal;telemetry?:ProviderSignals;previousSources?:ReadonlyMap<string,SourceOutcome>;}
const equalSets=(a:Set<string>,b:Set<string>)=>a.size===b.size&&[...a].every(x=>b.has(x));
export function createTempodromParser(source:SourceDefinition,runId:RunId,timestamp:string,scope:CollectionScope={kind:'all-published'}){
 const cards=new Map<string,Card>(),claims=new Map<string,Claim>(),history=new Map<string,{reference:Related;evidence:EvidenceRef}>(),pageProofs:EvidenceRef[]=[];const required=new Set<string>();let rootParsed=false;
 return {get pageProofs(){return pageProofs;},get duplicateCards(){return 0;},
 closure(){if(!rootParsed||required.size+history.size!==claims.size||![...required,...history.keys()].every(u=>claims.has(u)))return false;
  const changes=[...claims.values()].flatMap(c=>c.reschedule?[c.reschedule]:[]);
  return scope.kind!=='all-published'||changes.filter(c=>c.old).every(c=>changes.filter(o=>o.from===c.from&&o.to===c.to&&o.title===c.title&&o.old!==c.old).length===1);
 },
 parse(page:SourceResult,observedAt=timestamp):ParsedPage{
  if(page.status!==200||!page.contentType?.includes('text/html'))fail('non-html-source-response');
  const url=official(page.url);if(url.search||url.hash)fail('unexpected-source-query');const doc=document(page.body);
  const evidence:EvidenceRef={sourceId:source.id,runId,url:page.url,captureHash:page.capture.sha256,locator:'source-fields',excerpt:null};
  if(page.url===PROGRAMME){
   if(rootParsed)fail('repeated-programme-response');one(doc,n=>tag(n,'h1')&&clean(n)==='Programm & Tickets','missing-programme-heading');
   const canonical=attr(one(doc,n=>tag(n,'link')&&attr(n,'rel')==='canonical','missing-programme-canonical'),'href');if(canonical!==PROGRAMME)fail('programme-canonical-mismatch');
   const list=one(doc,n=>cls(n,'event-list-program'),'missing-programme-list');if(find(doc,n=>(attr(n,'rel')??'').split(/\s+/).includes('next')||/pagination|load.?more|infinite|next-page/i.test(attr(n,'class')??'')).length)fail('unsupported-programme-continuation');
   if(find(list,n=>tag(n,'form')||tag(n,'select')||/pagination|load.?more|infinite|next-page/i.test(attr(n,'class')??'')||attr(n,'rel')==='next').length)fail('unsupported-programme-continuation');
   const data=structured(doc),entries=find(list,n=>cls(n,'event-item'));if(!entries.length||entries.length!==data.length)fail('programme-card-data-mismatch');
   const structuredMap=new Map(data.map(e=>[e.url,e]));if(structuredMap.size!==data.length)fail('duplicate-structured-event-url');
   for(const entry of entries){
    const href=detailURL(attr(entry,'data-href')??'',PROGRAMME),e=structuredMap.get(href);if(!e||cards.has(href))fail('duplicate-or-unstructured-card');
    const link=one(entry,n=>tag(n,'a')&&cls(n,'stretched-link'),'missing-primary-card-link');if(detailURL(attr(link,'href')??'',PROGRAMME)!==href)fail('conflicting-primary-card-link');
    if(clean(one(entry,n=>tag(n,'h3'),'missing-card-title'))!==decodeText(e!.name))fail('card-title-mismatch');
    const listingDate=(suffix:string)=>{const day=attr(entry,'data-day'+suffix),month=attr(entry,'data-month'+suffix);if(!day)return null;if(!/^\d{8}$/.test(day)||month!==day.slice(0,6))return fail('card-date-mismatch');return civil(`${day.slice(0,4)}-${day.slice(4,6)}-${day.slice(6)}`).date;};
    const start=e!.startDate?civil(e!.startDate):null,end=e!.endDate?civil(e!.endDate):null,listedStart=listingDate(''),rawEnd=listingDate('-end'),listedEnd=rawEnd==='1970-01-01'?null:rawEnd;
    if(start&&listedStart&&listedStart!==start.date)fail('card-date-mismatch');
    if(end&&listedEnd&&listedEnd!==end.date)fail('card-range-mismatch');
    const timing=find(entry,n=>cls(n,'event-info-times'));if(unknownClock(e!,timing.length===1?clean(timing[0]!):'')){}else if(start?.time){if(timing.length!==1)fail('missing-card-labelled-times');const doors=e!.doorTime?civil(e!.doorTime):null,label=clean(timing[0]!),show=`Beginn: ${start.time} Uhr`;if(doors?label!==`${show} | Einlass: ${doors.time} Uhr`:start.time==='00:00'||(label!==show&&!label.startsWith(show+' | Einlass: ')))fail('card-labelled-times-mismatch');}else if(start&&timing.length)fail('untyped-range-card-clock');
    const raw=clean(entry),unknownBadges:NonNullable<Card['unknownBadges']>=[];
    const flags=find(entry,n=>cls(n,'no-tickets')).flatMap(n=>{
     const labels={moved:'Verschoben',sold:'Ausverkauft',canceled:'Abgesagt',vvk:'Bald im VVK'};const keys=Object.keys(labels) as (keyof typeof labels)[],classes=keys.filter(k=>cls(n,k)),text=clean(n);
     if(classes.length>1||!text)fail('unsupported-card-status');
     const result=classifyNotice(text,value=>keys.find(k=>labels[k]===value),{...evidence,locator:`.event-item[data-href="${href}"] .no-tickets`});
     if('recognized'in result){if(classes[0]!==result.recognized)fail('unsupported-card-status');}else unknownBadges.push(result);
     const key=classes[0];return key?[key==='vvk'?'presale':key]:[];
    });
    if(new Set(flags).size!==flags.length||new Set(unknownBadges.map(b=>b.notice.text)).size!==unknownBadges.length)fail('unsupported-card-status');
    cards.set(href,{event:e!,raw,flags,listedStart,listedEnd,unknownBadges,evidence:{...evidence,locator:'programme-visible-and-structured'}});
   }
   const primaryLinks=new Set(find(doc,n=>tag(n,'a')&&Boolean(primaryLink(attr(n,'href')??'',PROGRAMME))).map(n=>primaryLink(attr(n,'href')!,PROGRAMME)!));
   if(!equalSets(primaryLinks,new Set(cards.keys())))fail('unparsed-primary-event-link');
   for(const [url,card] of cards){const start=card.event.startDate?civil(card.event.startDate).date:card.listedStart,end=card.event.endDate?civil(card.event.endDate).date:card.listedEnd;if(scope.kind==='all-published'||((scope.from===null||!end||end>=scope.from)&&(scope.to===null||!start||start<=scope.to)))required.add(url);}
   rootParsed=true;pageProofs.push({...evidence,locator:'complete-unfiltered-visible-structured-programme'});
   return {observations:[],links:[...required].map(url=>({url,kind:'page'})),termination:'source-end',emptyEvidence:required.size===0,hydrationMatched:true,scopeProven:true,locationIds:source.servedLocationIds,evidenceLocator:'complete-unfiltered-visible-structured-programme'};
  }
  const detail=detailURL(page.url);let card=cards.get(detail);const context=history.get(detail);
  if((!required.has(detail)&&!context)||claims.has(detail))fail('unlinked-or-repeated-detail');
  if(!card){const own=structured(doc);if(own.length!==1||own[0]!.url!==detail||civil(own[0]!.startDate).date!==context!.reference.date||decodeText(own[0]!.name)!==context!.reference.change.title)fail('linked-history-own-fields-mismatch');card={event:own[0]!,raw:'Linked historical reference; no programme-root field corroboration claimed',flags:['moved'],evidence:{...context!.evidence,locator:'published-parent-history-link'}};}
  const claim=parseDetail(doc,card!,{...evidence,locator:context?'linked-history-own-labelled-fields':'detail-labelled-fields-description-slots'},timestamp);
  if(context&&(!claim.reschedule?.old||claim.reschedule.from!==context.reference.change.from||claim.reschedule.to!==context.reference.change.to||claim.reschedule.title!==context.reference.change.title||!claim.relatedLinks.some(r=>r.url===context.evidence.url)))fail('unproven-linked-history-reciprocity');
  claims.set(detail,claim);const links:ParsedPage['links']=[];
  for(const reference of claim.relatedLinks){
   if(cards.has(reference.url)){const current=cards.get(reference.url)!;if(civil(current.event.startDate).date!==reference.date||decodeText(current.event.name)!==reference.change.title)fail('conflicting-current-history-target');continue;}
   if(scope.kind==='date-bounded'&&((scope.from!==null&&reference.date<scope.from)||(scope.to!==null&&reference.date>scope.to)))continue;
   if(context||reference.change.old)fail('unclosed-linked-history-route');
   const before=history.get(reference.url);if(before&&JSON.stringify(before.reference)!==JSON.stringify(reference))fail('conflicting-linked-history-reference');
   if(!before){history.set(reference.url,{reference,evidence});links.push({url:reference.url,kind:'detail'});}
  }
  if(!claim.observations.length)return {observations:[],links,termination:'source-end',emptyEvidence:false,hydrationMatched:true,scopeProven:true,locationIds:source.servedLocationIds,evidenceLocator:'verified-detail-dropped-row',warnings:claim.warnings};
  const observations=claim.detailConfirmsStart&&!context?claim.observations.filter(o=>!startedDuringDetail(o,scope,timestamp,observedAt)):claim.observations;
  return {observations,links,termination:context?null:'source-end',emptyEvidence:observations.length===0,hydrationMatched:true,scopeProven:!context,locationIds:source.servedLocationIds,evidenceLocator:context?'linked-history-own-labelled-fields':'detail-labelled-fields-description-slots',warnings:claim.warnings};
 }
 };
}
const diagnostic=(code:string,evidence:EvidenceRef[]=[]):Diagnostic=>({code,message:code.replaceAll('-',' '),evidence});
export async function collectTempodromSource(request:{runId:RunId;scope:CollectionScope},source:SourceDefinition,services:TempodromServices,limits:{maxRequests?:number;maxDurationMs?:number}={}):Promise<SourceOutcome>{
 const startedAt=services.clock(),parser=createTempodromParser(source,request.runId,services.referenceTime??startedAt,request.scope),diagnostics:Diagnostic[]=[];const previous=services.previousSources?.get(source.id);
 const outcome=await crawlSource({...request,source:{...source,...limits},fixture:{adapterVersion:VERSION,passed:true,reference:'tempodrom/manifest.json + tempodrom-adapter.test.ts'},...(previous&&request.scope.kind==='all-published'?{previous}:{})},{now:()=>Date.parse(services.clock()),transport:bindSourceTransport(services.transport,{signal:services.signal}),parse:page=>{
  try{return providerStageSync(services.telemetry,'extraction',()=>parser.parse(page,services.clock()),{sourceId:source.id,adapterVersion:VERSION});}catch(error){const code=error instanceof SourceError&&/^[a-z-]+$/.test(error.message)?error.message:'invalid-source-layout';diagnostics.push(diagnostic(code,[{sourceId:source.id,runId:request.runId,url:page.url,captureHash:page.capture.sha256,locator:'rejected-source-fields',excerpt:null}]));throw error;}
 }});
 outcome.diagnostics.push(...diagnostics);
 if(!parser.closure()){outcome.diagnostics.push(diagnostic('calendar-detail-closure-incomplete',parser.pageProofs.slice(-1)));markSourceIncomplete(outcome);}
 // Expanded slots have no range end; an unsplit continuous run overlaps every day through its end.
 outcome.observations=outcome.observations.filter(({facts:{schedule}})=>{const start=schedule.show!.localDate,end=schedule.end?.localDate??start;return request.scope.kind==='all-published'||((request.scope.from===null||end>=request.scope.from)&&(request.scope.to===null||start<=request.scope.to));});
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(services.referenceTime??startedAt));
 if(request.scope.kind==='all-published'||request.scope.to===null||today<=request.scope.to){
  for(const o of outcome.observations){const {schedule,kind,lifecycle}=o.facts;
   if(kind==='performance'&&lifecycle!=='cancelled'&&schedule.show?.resolution==='date_only'&&schedule.end?.resolution==='date_only'&&schedule.show.localDate<today&&today<=schedule.end.localDate){
    schedule.show={...schedule.show,localDate:today,interpretation:'Berlin collection day within the published continuous run'};o.payloadHash=payload(o);
   }
  }
 }
 if(previous&&request.scope.kind==='date-bounded'){
  if(previous.sourceId!==source.id||previous.adapterVersion!==VERSION||previous.status!=='success'||JSON.stringify(previous.requestedScope)!==JSON.stringify(request.scope)){outcome.diagnostics.push(diagnostic('baseline-scope-mismatch'));markSourceIncomplete(outcome);}
  else {
   const before=SourceOutcomeSchema.parse(previous),after=new Map(outcome.observations.map(o=>[o.identity.occurrenceKey,o]));
   for(const old of before.observations){const current=after.get(old.identity.occurrenceKey);if(!current)continue;const a=old.facts,b=current.facts;
    if(a.notices.some(n=>!b.notices.some(m=>m.kind===n.kind))){outcome.diagnostics.push(diagnostic('critical-field-loss-review',current.evidence));markSourceIncomplete(outcome);}
    outcome.diagnostics.push(...optionalFieldLoss(old,current));
   }
   if(before.observations.length>=10){
    if(outcome.observations.length<before.observations.length*0.7){outcome.diagnostics.push(diagnostic('count-drop-review'));markSourceIncomplete(outcome);}
   }
  }
 }
 for(const o of outcome.observations)o.evidence=[...new Map([...o.evidence,...parser.pageProofs].map(e=>[JSON.stringify(e),e])).values()];
 for(const p of outcome.partitions){p.recordCount=outcome.observations.length;p.duplicateCount+=parser.duplicateCards;const dates=outcome.observations.map(o=>o.facts.schedule.show!.localDate).sort();p.publishedDateExtrema={from:dates[0]??null,to:dates.at(-1)??null};if(p.complete&&!outcome.observations.length)p.emptyEvidence=[...parser.pageProofs];}
 outcome.startedAt=startedAt;outcome.finishedAt=services.clock();return providerStageSync(services.telemetry,'validation',()=>SourceOutcomeSchema.parse(outcome),{sourceId:source.id,adapterVersion:VERSION});
}
export const tempodromAdapter:ProviderAdapter<TempodromServices>={definition:tempodromRegistry.providers[0]!,async collect(request,services){const source=await collectTempodromSource(request,tempodromRegistry.sources[0]!,services);return providerStageSync(services.telemetry,'validation',()=>gateLegacyProviders({registry:tempodromRegistry,...request,startedAt:source.startedAt,finishedAt:services.clock(),sources:[source]})[0]!);}};
