import {dateFromParts,sha256 as hash} from '../../parsing/primitives.js';
import {findNodes as rawFind,rawNodeText as rawText} from '../../parsing/html.js';
import {factsWithoutNoticeEvidence as semanticFacts} from '../../events/facts-projection.js';
import {classifyNotice} from '../../parsing/notices.js';
import {droppedRow} from '../../parsing/event-rows.js';
import {SourceOccurrenceSchema,type SourceOccurrence,type EvidenceRef,type EventSchedule,type EventTime,type Diagnostic} from '@raus-in-berlin/events';
import {BUILDING,LARGE,SMALL,SOURCE,HOME} from './definition.js';
import {attr,cls,find,one,tag,clean,document,detailURL,safeTicket,fail,type Node} from './html.js';
import {berlinTime,germanHeading} from './time.js';
export {hash};
export const decodeText=(value:string)=>clean(document(new TextEncoder().encode('<span>'+value.replaceAll('<','&lt;').replaceAll('>','&gt;')+'</span>')));
export interface EventData {name:string;description:string;url:string;startDate:string;endDate:string;doorTime?:string;eventStatus:string;location:unknown;offers?:Record<string,unknown>;}
export function structured(doc:Node):EventData[]{
 const scripts=rawFind(doc,n=>tag(n,'script')&&attr(n,'type')==='application/ld+json');if(scripts.length!==1)fail('ambiguous-structured-programme');
 let data:unknown;try{data=JSON.parse(rawText(scripts[0]!));}catch{fail('invalid-event-json');}
 const rows=Array.isArray(data)?data:[data];if(!rows.length)fail('unproven-empty-programme');
 return rows.map(value=>{
  if(!value||typeof value!=='object'||Array.isArray(value))return fail('invalid-event-data');const e=value as Record<string,unknown>;
  if(e['@type']!=='Event'||['name','description','url','eventStatus'].some(k=>typeof e[k]!=='string')||['startDate','endDate'].some(k=>e[k]!=null&&typeof e[k]!=='string')||!e.location||typeof e.location!=='object')fail('invalid-event-fields');
  if(e.doorTime!==undefined&&typeof e.doorTime!=='string'||e.offers!==undefined&&(!e.offers||typeof e.offers!=='object'||Array.isArray(e.offers)))fail('invalid-offer-or-doors');
  const row={...e,startDate:e.startDate??'',endDate:e.endDate??''} as unknown as EventData;if(detailURL(row.url)!==row.url)fail('noncanonical-event-url');if(row.startDate)civil(row.startDate);if(row.endDate)civil(row.endDate);if(row.doorTime)civil(row.doorTime);return row;
 });
}
export function civil(value:string):{date:string;time:string|null}{const m=/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}):00)?$/.exec(value);if(!m)fail('unsupported-civil-schedule');berlinTime(m![1]!,m![2]??null,value);return {date:m![1]!,time:m![2]??null};}
/** Exact observed placeholder grammar; midnight alone is never proof of unknown time. */
export function unknownClock(e:EventData,label:string){return Boolean(e.startDate&&e.endDate&&civil(e.startDate).time==='00:00'&&civil(e.endDate).date===civil(e.startDate).date&&e.doorTime===undefined&&label==='Beginn: tbd | Einlass: tbd');}
export const comparable=(e:EventData)=>JSON.stringify([e.name,e.description,e.startDate,e.endDate,e.doorTime??null,e.eventStatus,e.location,e.offers??null]);
export interface Card {event:EventData;raw:string;flags:string[];evidence:EvidenceRef;listedStart?:string|null;listedEnd?:string|null;unknownBadges?:{notice:SourceOccurrence['facts']['notices'][number];diagnostic:Diagnostic}[];}
function controls(node:Node,keepUnknown:(text:string,locator:string,recognize:(text:string)=>string|undefined)=>string|undefined):string[]{return find(node,n=>tag(n,'a')&&cls(n,'big-btn')).flatMap(n=>{
 const classes=(attr(n,'class')??'').split(/\s+/),state=classes.filter(k=>['sold','moved','canceled','vvk'].includes(k));if(state.length>1)fail('contradictory-status-control');
 const text=clean(n);if(!text)fail('unknown-event-control');
 const recognized=keepUnknown(text,'a.big-btn',value=>Object.entries({'Ausverkauft':'sold','Termin verschoben':'moved','Die Veranstaltung wurde abgesagt':'canceled','Bald im VVK Email-Erinnerung erhalten':'vvk','Tickets kaufen':'tickets','Premium Lounge Upgrade':'tickets'}).find(([label])=>label===value)?.[1]);
 if(recognized&&(state[0]??'tickets')!==recognized)fail('changed-status-control');
 const key=state[0]??recognized;return key?[key==='vvk'?'presale':key]:[];
});}
const germanDate=(raw:string)=>{const m=/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(raw);if(!m)fail('invalid-notice-date');const date=dateFromParts(m![1]!,m![2]!,m![3]!);berlinTime(date,null,raw);return date;};
export interface Change {from:string;to:string;title:string;old:boolean;}
export interface Related {url:string;date:string;change:Change;}
export interface Claim {observations:SourceOccurrence[];reschedule?:Change;relatedLinks:Related[];warnings:Diagnostic[];detailConfirmsStart?:boolean;}
export {semanticFacts};
export const payload=(o:SourceOccurrence)=>hash(JSON.stringify({facts:semanticFacts(o.facts),ticketUrls:[...o.ticketUrls].sort()}));
function priorHour(show:EventTime,raw:string):EventTime{const midnight=Date.parse(show.localDate+'T00:00:00Z');const minutes=Number(show.localTime!.slice(0,2))*60+Number(show.localTime!.slice(3))-60;const date=new Date(midnight+Math.floor(minutes/1440)*86400000).toISOString().slice(0,10);const total=(minutes+1440)%1440;return berlinTime(date,`${String(Math.floor(total/60)).padStart(2,'0')}:${String(total%60).padStart(2,'0')}`,raw);}
export function parseDetail(doc:Node,card:Card,evidence:EvidenceRef,timestamp:string):Claim{
 const e=structured(doc);if(e.length!==1||e[0]!.url!==card.event.url)return fail('programme-detail-field-mismatch');const observed=e[0]!;
 const data={...observed,startDate:observed.startDate||card.event.startDate,endDate:observed.endDate||card.event.endDate};
 if(comparable(data)!==comparable({...card.event,startDate:card.event.startDate||data.startDate,endDate:card.event.endDate||data.endDate}))fail('programme-detail-field-mismatch');
 const canonical=detailURL(attr(one(doc,n=>tag(n,'link')&&attr(n,'rel')==='canonical','missing-detail-canonical'),'href')??'',data.url);if(canonical!==data.url)fail('detail-canonical-mismatch');
 const side=one(doc,n=>cls(n,'side-teaser-menu'),'missing-event-header');const selectedTitle=clean(one(side,n=>tag(n,'h1'),'missing-detail-title')),title=decodeText(data.name),usableTitle=Boolean(title)&&selectedTitle===title;const sub=one(side,n=>tag(n,'h2'),'missing-detail-subtitle'),subtitle=clean(sub),support=find(sub,n=>cls(n,'event-info-support'));let comparableSubtitle=subtitle;if(support.length){if(support.length!==1||!/^Support: /.test(clean(support[0]!)))fail('unsupported-support-subtitle');comparableSubtitle=subtitle.replace(clean(support[0]!),'- '+clean(support[0]!).slice('Support: '.length));}if(comparableSubtitle!==decodeText(data.description))fail('detail-subtitle-mismatch');
 const dl=one(side,n=>tag(n,'dl'),'missing-labelled-header');const fields=new Map<string,string>();let key:string|null=null;
 for(const n of 'children'in dl?dl.children:[]){if(tag(n,'dt'))key=clean(n);else if(tag(n,'dd')){if(!key||fields.has(key)||!['Einlass','Beginn','Ort','Preis'].includes(key))return fail('unexpected-header-field');fields.set(key,clean(n));}}
 const room=fields.get('Ort');
 const place=data.location as {name?:unknown;address?:{streetAddress?:unknown;postalCode?:unknown;addressLocality?:unknown;addressCountry?:unknown}};if(place.name!=='Tempodrom Berlin'||place.address?.streetAddress!=='Möckernstr. 10'||place.address.postalCode!=='10963'||place.address.addressLocality!=='Berlin'||place.address.addressCountry!=='DE')fail('conflicting-structured-location');
 const location=room==='Große Arena'?LARGE:room==='Kleine Arena'?SMALL:BUILDING;
 const heading=one(side,n=>cls(n,'date')&&cls(n,'txt'),'missing-visible-date');const dateText=(n:Node):string=>cls(n,'atc-tempodrom')?'':'children'in n?n.children.map(dateText).join(''):'data'in n?n.data:'';
 const rawDate=dateText(heading).replace(/\s+/g,' ').trim(),visible=rawDate?germanHeading(rawDate):null;
 const machineStart=data.startDate?civil(data.startDate):null,machineEnd=data.endDate?civil(data.endDate):null;
 const dates=[machineStart?.date,card.listedStart,visible?.from].filter(Boolean),ends=[machineEnd?.date,card.listedEnd,visible?.to].filter(Boolean);
 if(new Set(dates).size>1||new Set(ends).size>1)fail('visible-structured-date-mismatch');
 const date=dates[0],endDate=ends[0];
 const body=one(doc,n=>attr(n,'id')==='event-txt-1','missing-description'),description=clean(body);
 const notices:SourceOccurrence['facts']['notices']=card.unknownBadges?.map(b=>b.notice)??[],warnings=card.unknownBadges?.map(b=>b.diagnostic)??[];
 if(location===BUILDING&&date&&title)warnings.push({code:'room-fallback',message:'No recognized room; using the Tempodrom building',evidence:[evidence]});
 if(!description)warnings.push({code:'missing-description',message:'No description in the event body',evidence:[evidence]});
 const keepUnknown=(text:string,locator:string,recognize:(text:string)=>string|undefined)=>{const result=classifyNotice(text,recognize,{...evidence,locator});if('recognized'in result)return result.recognized;notices.push(result.notice);warnings.push(result.diagnostic);};
 const control=controls(doc,keepUnknown);if(JSON.stringify([...card.flags].sort())!==JSON.stringify(control.filter(v=>['moved','sold','canceled','presale'].includes(v)).sort()))fail('card-detail-status-mismatch');
 if(!data.eventStatus.trim())fail('unsupported-machine-status');
 const status=keepUnknown(data.eventStatus,'application/ld+json eventStatus',value=>{const status=value.replace(/^https?:\/\/schema\.org\//,'');return ['EventScheduled','EventCancelled'].includes(status)?status:undefined;});
 if(!date){
  const cancelled=control.includes('canceled');if(endDate||control.includes('moved')||find(body,n=>tag(n,'table')).length||/^(?:Roncalli Weihnachtscircus|Holiday on Ice|MARILLION)(?:\s|$)/i.test(title)||/^(?:Ersatztermin|Verschoben|Verlegt|Postponed|Cancelled)/i.test(subtitle)||/\b(?:Spielplan|Spielzeiten|Beginnzeiten|Session|Vorstellungen)\s*:|\b(?:verlegt|verschoben|abgesagt)\b/i.test(description)||(status==='EventCancelled')!==cancelled||cancelled!==/ABGESAGT/i.test(subtitle))fail('undated-production-shape-unproven');
  const drop=droppedRow(usableTitle?'missing-date':'missing-title',evidence,1),literal=[...notices.map(n=>n.text),...cancelled?[subtitle+' / Die Veranstaltung wurde abgesagt']:[],...control.includes('sold')?['Ausverkauft']:[]];
  return {observations:[],relatedLinks:[],warnings:[...warnings,drop,...literal.map(message=>({code:'dropped-row-status-notice',message,evidence:drop.evidence}))]};
 }
 const start={date,time:machineStart?.time??null},end={date:endDate??date,time:machineEnd?.time??null};
 if(!usableTitle&&start.date!==end.date)fail('untitled-production-slot-count-unproven');
 const tbd=unknownClock(data,`Beginn: ${fields.get('Beginn')} | Einlass: ${fields.get('Einlass')}`);if(tbd)start.time=null;
 if(end.time!==null||end.date<start.date)fail('unsupported-end-date');
 const rawHeader=clean(side);
 const refs=[card.evidence,evidence];let lifecycle:SourceOccurrence['facts']['lifecycle']=status==='EventScheduled'?'scheduled':'unknown';let kind:SourceOccurrence['facts']['kind']='performance';let change:Claim['reschedule'];
 const notice=(k:SourceOccurrence['facts']['notices'][number]['kind'],value:string,prior:EventSchedule|null=null)=>notices.push({kind:k,text:value,priorSchedule:prior,priorLocationIds:prior?[location]:[],replacementOccurrenceId:null,evidence:refs});
 let base:EventSchedule={show:berlinTime(start.date,start.time,fields.get('Beginn')?'Beginn '+fields.get('Beginn'):rawHeader),doors:null,end:start.time===null&&!tbd&&(machineStart||end.date!==start.date)?berlinTime(end.date,null,rawHeader):null,rawDateText:rawHeader};
 if(start.time!==null){if(end.date!==start.date||fields.get('Beginn')!==start.time+' Uhr')return fail('labelled-show-mismatch');const door=data.doorTime?civil(data.doorTime):null;if(door&&door.date===start.date&&door.time!==null&&fields.get('Einlass')===door.time+' Uhr')base.doors=berlinTime(door.date,door.time,'Einlass '+fields.get('Einlass'));else warnings.push({code:'unusable-doors-time',message:'Optional doors time was not corroborated',evidence:refs});}
 else if(!tbd&&(data.doorTime!==undefined||fields.has('Beginn')||fields.has('Einlass'))){if(machineStart||start.date!==end.date)fail('ambiguous-range-clock');warnings.push({code:'unusable-show-time',message:'Optional show clock cannot be corroborated without a structured start',evidence:refs});base.end=null;}
 if(control.includes('moved')){
  if(status!=='EventCancelled'||control.some(v=>v==='sold'||v==='canceled'))fail('contradictory-reschedule');
  const elvis=/^Die Veranstaltung [„"](.+?)[“"] vom (\d{1,2}\.\d{1,2}\.\d{4}) wird auf den (\d{1,2}\.\d{1,2}\.\d{4}) verschoben\./.exec(description);
  const lune=/^Statement des Veranstalters:\s*(Das Konzert wurde vom (\d{1,2}\.\d{1,2}\.\d{4}) auf den (\d{1,2}\.\d{1,2}\.\d{4}) verschoben\.)/.exec(description);
  const jenke=/^Statement des Veranstalters:\s*["„]Leider muss die Tour von (.+?), am (\d{1,2}\.\d{1,2}\.\d{4}), aus terminlichen Gründen verschoben werden\. Die Tickets behalten ihre Gültigkeit für den neuen Termin am (\d{1,2}\.\d{1,2}\.\d{4})\s*\./.exec(description);
  // The history prose can repeat the new date as an earlier slot. Take only the explicit
  // target from the notice; the corroborated detail header remains authoritative for this slot.
  const chained=subtitle==='VERSCHOBEN!'?/^Achtung: Die Show, welche ursprünglich am \d{1,2}\.\d{1,2}\.\d{4} in der Zitadelle stattfinden sollte und dann am \d{1,2}\.\d{1,2}\.\d{4} im Tempodrom, muss erneut verschoben werden\. Neuer Termin ist der (\d{1,2}\.\d{1,2}\.\d{4})\./.exec(description):null;
  const match=elvis??lune??jenke;const target=chained??/^verschoben auf den (\d{1,2}\.\d{1,2}\.\d{4})(?:\s*\||$)/i.exec(subtitle);
  const rows=[...description.matchAll(/Vom (\d{1,2}\.\d{1,2}\.\d{4}) verlegt auf den (\d{1,2}\.\d{1,2}\.\d{4})/g)];
  const multi=!match&&target&&subtitle===target[0]&&rows.length>=2&&rows.length<=4&&new Set(rows.map(r=>germanDate(r[1]!))).size===rows.length&&rows.every(r=>germanDate(r[2]!)>germanDate(r[1]!))?rows.filter(r=>germanDate(r[1]!)===start.date):[];
  const linkedTargets=(literal:string)=>find(body,n=>tag(n,'a')&&Boolean(attr(n,'href'))).filter(a=>{if(clean(a)!==literal)return false;try{const u=new URL(attr(a,'href')!,data.url);return u.origin===new URL(HOME).origin&&/^\/event\/[^/]+\/$/.test(u.pathname);}catch{return false;}});
  const mrow=target&&multi.length===1&&germanDate(multi[0]![2]!)===germanDate(target[1]!)&&linkedTargets(multi[0]![2]!).length===1?multi[0]!:null;
  const placeholder=!match&&!mrow&&description==='Weitere Infos folgen.'&&target&&subtitle===target[0]?target:null;
  if(!target||(!match&&!placeholder&&!mrow&&!chained)||(match&&(germanDate(match[2]!)!==start.date||germanDate(match[3]!)!==germanDate(target[1]!)||((elvis||jenke)&&decodeText(match[1]!)!==title)))||((placeholder||chained)&&germanDate(target[1]!)<=start.date))return fail('unsupported-reschedule-notice');
  lifecycle='rescheduled';kind='notice';change={from:start.date,to:germanDate(target[1]!),title,old:true};notice('reschedule',chained?.[0]??match?.[0]??mrow?.[0]??subtitle,structuredClone(base));
 }else if(control.includes('canceled')){if(status!=='EventCancelled'||!/ABGESAGT/i.test(subtitle))fail('contradictory-cancellation');lifecycle='cancelled';notice('cancellation',subtitle+' / Die Veranstaltung wurde abgesagt');}
 else if(status==='EventCancelled')fail('unexplained-machine-cancellation');
 else if(/^(?:Verschoben|Verlegt|Abgesagt|Postponed|Cancelled)/i.test(subtitle))fail('unsupported-occurrence-change');
 const replacement=/^Ersatztermin vom (\d{1,2}\.\d{1,2}\.\d{4})\b/.exec(subtitle);
 const tempodromReplacement=/^Ersatztermin vom \d{1,2}\.\d{1,2}\.\d{4} aus der Zitadelle \+ Ersatztermin Tempodrom (\d{1,2}\.\d{1,2}\.\d{4})$/.exec(subtitle);
 if(replacement){const from=germanDate((tempodromReplacement??replacement)[1]!);if(tempodromReplacement&&from>=start.date)fail('unproven-current-replacement-date');change={from,to:start.date,title,old:false};notice('other',subtitle);}
 // Current-event venue/date changes require reviewed grammar; biographies and generic house rules do not establish them.
 const paragraphs=find(body,n=>tag(n,'p')).slice(0,6).map(clean);
 for(const paragraph of paragraphs){const historical=/^(?:Die Veranstaltung|Das Konzert) wurde vom (\d{1,2}\.\d{1,2}\.\d{4}) auf den (\d{1,2}\.\d{1,2}\.\d{4}) verschoben\./.exec(paragraph);if(historical&&change?.old){if(germanDate(historical[1]!)!==change.from||germanDate(historical[2]!)!==change.to)fail('conflicting-old-reschedule-notice');continue;}if(historical){if(germanDate(historical[2]!)!==start.date||germanDate(historical[1]!)>=start.date||status!=='EventScheduled')fail('unproven-current-replacement-date');notice('other',paragraph);change??={from:germanDate(historical[1]!),to:start.date,title,old:false};continue;}if(!change&&/^(?:Die Veranstaltung|Das Konzert|Diese Show)\s+(?:wird|wurde|ist)\b.{0,160}\b(?:verlegt|verschoben|abgesagt)\b/i.test(paragraph))fail('unsupported-occurrence-change');}
 const offer=data.offers;let availability:SourceOccurrence['facts']['availability']='unknown';const tickets:string[]=[];
 if(offer){if(typeof offer.availability!=='string'||!['http://schema.org/InStock','http://schema.org/SoldOut','https://schema.org/InStock','https://schema.org/SoldOut'].includes(offer.availability))return fail('unsupported-offer-availability');availability=offer.availability.endsWith('/SoldOut')?'sold_out':'available';if(typeof offer.url!=='string')return fail('missing-offer-url');tickets.push(safeTicket(offer.url));}
 for(const a of find(body,n=>tag(n,'a')&&Boolean(attr(n,'href')))){let paragraph=a.parent;while(paragraph&&paragraph!==body&&!tag(paragraph,'p'))paragraph=paragraph.parent;if(/^(?:here|hier)\.?$/i.test(clean(a))&&paragraph&&paragraph!==body&&/\bTickets(?:\s+gibt\s+es|\s+and\s+more\s+information)?\s+(?:here|hier)\s*\.?\s*$/i.test(clean(paragraph)))tickets.push(safeTicket(attr(a,'href')!));}
 if(control.includes('presale')&&offer)fail('contradictory-presale-offer');if(control.includes('sold')!==(availability==='sold_out'))fail('sold-out-evidence-mismatch');if((kind==='notice'||lifecycle==='cancelled')&&availability==='available')fail('contradictory-change-availability');
 const labels=[...(control.includes('presale')?[{field:'presale_notice',value:'Bald im VVK Email-Erinnerung erhalten'}]:[]),{field:'source_status',value:data.eventStatus},{field:'subtitle',value:subtitle},...(room?[{field:'room',value:room}]:[]),...(offer?Object.entries(offer).filter(([k,v])=>['price','lowPrice','highPrice','priceCurrency','availability'].includes(k)&&typeof v==='string').map(([k,v])=>({field:'offer_'+k,value:String(v)})):[])];
 const tables=find(body,n=>tag(n,'table'));if(start.time===null&&(/^(?:Roncalli Weihnachtscircus|Holiday on Ice)(?:\s|$)/.test(title))&&!tables.length)fail('missing-required-performance-table');const slots:{date:string;time:string|null;raw:string}[]=[];let relativeDoors:string|null=null;
 if(tables.length){
  if(start.time!==null||tables.length!==1||!(/Spielzeiten \(Beginn\)/.test(description)||/Spielplan \d{4} mit Beginnzeiten/.test(description)))fail('unsupported-performance-table');
  for(const row of find(tables[0]!,n=>tag(n,'tr'))){const raw=clean(row),cells=find(row,n=>tag(n,'td')||tag(n,'th')).map(clean),dates=[...raw.matchAll(/\b\d{2}\.\d{2}\.\d{4}\b/g)],times=[...raw.matchAll(/\b\d{1,2}:\d{2}\b/g)];if(cells.length!==3)fail('unsupported-table-cells');if(dates.length&&(!/^\d{2}\.\d{2}\.\d{4}$/.test(cells[1]!)||!/^\d{1,2}:\d{2}(?: Uhr)?(?: \+ \d{1,2}:\d{2}(?: Uhr)?)*$/.test(cells[2]!)))fail('unsupported-table-time-cell');if(!dates.length){if(times.length||!/^Tag Datum Spielzeiten \(Beginn\)$/.test(raw))fail('unsupported-table-row');continue;}if(dates.length!==1||!times.length)fail('unsupported-table-row');const date=germanDate(dates[0]![0]);if(date<start.date||date>end.date)fail('table-date-outside-range');for(const time of times)slots.push({date,time:time[0].padStart(5,'0'),raw});}
  const rule=paragraphs.find(p=>/^Einlass findet jeweils 1 Stunde vorher statt\./.test(p)||/^Der Einlass ist jeweils 1 Stunde vorher\.$/.test(p));if(!rule)return fail('unproven-table-doors');relativeDoors=rule;
 }else if(start.time===null&&/^MARILLION$/i.test(title)){
  if(!paragraphs.includes('2 Tage hintereinander. 2 verschiedene Programme. Eine große Fan-Party !')||Date.parse(end.date)-Date.parse(start.date)!==86400000)fail('unproven-two-programme-dates');for(const date of [start.date,end.date])slots.push({date,time:null,raw:rawHeader+' / '+paragraphs[1]});
 }else {if(start.time===null){if(/\b\d{1,2}:\d{2}(?:\s*Uhr)?\b/.test(description)||/\b(?:Spielplan|Spielzeiten|Beginnzeiten|Session|Vorstellungen)\s*:/i.test(description))fail('new-range-performance-schedule');}slots.push({date:start.date,time:start.time,raw:rawHeader});}
 if(!slots.length||new Set(slots.map(s=>s.date+'T'+s.time)).size!==slots.length)fail('duplicate-or-empty-performance-slots');
 const expanded=tables.length>0||slots.length>1;
 if(!usableTitle&&(expanded||change))fail('detail-title-mismatch');
 const observations=usableTitle?slots.map(slot=>{
  const schedule=expanded?{show:berlinTime(slot.date,slot.time,slot.raw),doors:null as EventTime|null,end:null,rawDateText:slot.raw}:structuredClone(base);if(relativeDoors)schedule.doors=priorHour(schedule.show!,relativeDoors);
  const key=expanded?`${data.url}|${slot.date}|${slot.time??'date-only'}`:data.url;
  const unknownStatus=warnings.some(w=>w.code==='unrecognized-status-notice');
  const o=SourceOccurrenceSchema.parse({schemaVersion:1,id:'observation:tempodrom-'+hash(SOURCE+key),identity:{sourceId:SOURCE,occurrenceKey:key,keyStrength:expanded?'fallback':'occurrence_url',nativePerformanceId:null,productionId:expanded?data.url:null,aliases:[]},eventUrl:data.url,detailUrl:canonical,ticketUrls:[...new Set(tickets)].sort(),facts:{kind,title,description:description||null,schedule,locationIds:[location],lifecycle:unknownStatus?'unknown':lifecycle,availability:unknownStatus?'unknown':availability,sourceLabels:labels,notices},evidence:refs,payloadHash:hash('pending'),firstSeenAt:timestamp,lastSeenAt:timestamp,lastConfirmedAt:null,lastConfirmedRunId:null});o.payloadHash=payload(o);return o;
 }):[];
 const relatedLinks:Related[]=[];
 for(const a of find(body,n=>tag(n,'a')&&Boolean(attr(n,'href')))){
  let linked:URL;try{linked=new URL(attr(a,'href')!,data.url);}catch{continue;}
  if(linked.origin!==new URL(HOME).origin||!/^\/event\/[^/]+\/$/.test(linked.pathname))continue;
  const href=detailURL(linked.href),literal=clean(a);if(href===data.url)continue;
  if(!change||!/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(literal))fail('unqualified-linked-history');
  const date=germanDate(literal);if(date!==(change!.old?change!.to:change!.from))fail('linked-history-date-mismatch');
  relatedLinks.push({url:href,date,change:change!});
 }
 if(!usableTitle)warnings.push(droppedRow('missing-title',evidence,1),...notices.map(n=>({code:'dropped-row-status-notice',message:n.text,evidence:n.evidence})));
 return {observations,relatedLinks,warnings,detailConfirmsStart:Boolean(observed.startDate)||tables.length>0,...(change?{reschedule:change}:{})};
}
