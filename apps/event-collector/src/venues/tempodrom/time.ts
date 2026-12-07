import {dateFromParts,germanMonthNumber,germanShortMonths} from '../../parsing/primitives.js';
import {resolveLegacyBerlinTime,EventTimeSchema,type EventTime} from '@raus-in-berlin/events';
import {fail} from './html.js';
export function berlinTime(date:string,time:string|null,rawText:string):EventTime {
 const parsed=new Date(date+'T12:00:00Z');if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==date)fail('invalid-civil-date');
 const base={localDate:date,localTime:time,timezone:'Europe/Berlin' as const,rawText,interpretation:'Tempodrom literal civil date and explicit schedule label; unknown clocks and DST uncertainty preserved'};
 if(time===null)return EventTimeSchema.parse({...base,resolution:'date_only',instant:null,offset:null});
 if(!/^\d{2}:\d{2}$/.test(time)||Number(time.slice(0,2))>23||Number(time.slice(3))>59)fail('invalid-civil-time');
 return EventTimeSchema.parse({...base,...resolveLegacyBerlinTime(date,time)});
}

export function germanHeading(value:string):{from:string;to:string}{
 const part=`(\\d{1,2})\\. (${germanShortMonths.join('|')})\\.? (\\d{4})`;
 const range=new RegExp('^'+part+' bis '+part+'$').exec(value);
 const date=(d:string,m:string,y:string)=>{const result=dateFromParts(d,String(germanMonthNumber(m,true)),y);berlinTime(result,null,value);return result;};
 if(range)return {from:date(range[1]!,range[2]!,range[3]!),to:date(range[4]!,range[5]!,range[6]!)};
 const single=new RegExp('^(Sonntag|Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag), '+part+'$').exec(value);if(!single)return fail('invalid-visible-date-heading');
 const from=date(single[2]!,single[3]!,single[4]!);if(['Sonntag','Montag','Dienstag','Mittwoch','Donnerstag','Freitag','Samstag'][new Date(from+'T12:00:00Z').getUTCDay()]!==single[1])fail('visible-weekday-mismatch');return {from,to:from};
}
