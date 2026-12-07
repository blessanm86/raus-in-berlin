import {attr,tag,cls,parseHtmlBytes as document,createHtmlReaders,type HtmlNode as Node} from '../../parsing/html.js';
export {attr,tag,cls,document};
export type {Node};
import {SourceError} from '../../sources/transport.js';
import {HOME} from './definition.js';
import {officialUrl} from '../../parsing/official-url.js';
export const fail=(code:string):never=>{throw new SourceError('policy',code);};
export function hidden(n:Node):boolean {
 for(let node:Node|null=n;node;node=node.parent){
  if(['script','style','template','noscript'].some(name=>tag(node!,name))||attr(node,'hidden')!==undefined||attr(node,'aria-hidden')?.toLowerCase()==='true'||cls(node,'w-condition-invisible')||cls(node,'d-none')||/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(attr(node,'style')??''))return true;
 }
 return false;
}
export const {find,text,clean,one}=createHtmlReaders({hidden,isBlock:n=>'name'in n&&/^(p|div|section|article|li|ul|ol|tr|td|th|h[1-6])$/.test(n.name),fail});
export function official(input:string,base=HOME):URL {
 const url=officialUrl(input,base,[new URL(HOME).origin]);
 if([...url.searchParams.keys()].some(k=>/^(token|access_token|api.?key|authorization|password|secret|signature)$/i.test(k)))fail('unsafe-official-url');
 return url;
}
export function detailURL(input:string,base=HOME):string {const url=official(input,base);if(!/^\/event\/[^/]+\/$/.test(url.pathname))fail('unexpected-detail-url');return url.href;}
export function safeTicket(input:string):string {let url:URL;try{url=new URL(/^www\.[a-z0-9.-]+\.[a-z]{2,}\//i.test(input)?'https://'+input:input);}catch{return fail('invalid-ticket-url');}if(!['https:','http:'].includes(url.protocol)||url.username||url.password||[...url.searchParams.keys()].some(k=>/token|secret|password|signature|api.?key|authorization/i.test(k)))fail('unsafe-ticket-url');return url.href;}

export function primaryLink(input:string,base=HOME):string|null {
 if(!input||input.startsWith('#'))return null;let u:URL;try{u=new URL(input,base);}catch{return null;}
 if(u.origin!==new URL(HOME).origin||!/^\/event\/[^/]+\/$/.test(u.pathname))return null;
 if(u.search||u.hash)fail('unexpected-primary-event-query');return detailURL(u.href,base);
}
