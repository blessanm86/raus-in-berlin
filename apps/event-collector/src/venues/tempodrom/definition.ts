import {ProviderRegistrySchema,SourceIdSchema,LocationIdSchema} from '@raus-in-berlin/events';
export const HOME='https://www.tempodrom.de/';
export const PROGRAMME=HOME+'programm-und-tickets/';
export const VERSION='tempodrom-html-v2';
export const SOURCE=SourceIdSchema.parse('source:tempodrom-programme');
export const hosts=['www.tempodrom.de'];
export const LARGE=LocationIdSchema.parse('location:tempodrom-grosse-arena');
export const SMALL=LocationIdSchema.parse('location:tempodrom-kleine-arena');
export const BUILDING=LocationIdSchema.parse('location:tempodrom-building');
const locationIds=[LARGE,SMALL,BUILDING];
/** Independent fragment; source acceptance BLE150; default activation/migration belongs to BLE211. */
export const tempodromRegistry=ProviderRegistrySchema.parse({schemaVersion:1,
 venues:[{schemaVersion:1,id:'venue:tempodrom',aliases:[],name:'Tempodrom',locationIds,state:'enabled',blockedReason:null,sourceUrls:[PROGRAMME]}],
 locations:[[LARGE,'Große Arena','grosse-arena/'],[SMALL,'Kleine Arena','kleine-arena/'],[BUILDING,'Tempodrom','']].map(([id,name,path])=>({schemaVersion:1,id,aliases:[],name,venueId:'venue:tempodrom',parentLocationId:null,address:'Möckernstr. 10, 10963 Berlin',sourceUrls:[HOME+'location/'+path]})),
 sources:[{schemaVersion:1,id:SOURCE,adapterVersion:VERSION,origin:'venue-owned',venuePageUrl:PROGRAMME,delegationUrl:null,allowedHosts:hosts,entryUrls:[PROGRAMME],servedVenueIds:['venue:tempodrom'],servedLocationIds:locationIds,discovery:'html',terminationRule:'Unfiltered full programme visible/JSON-LD URL inventory agreement, every scope-overlapping primary detail required for room, performance table and labelled timing/status, identical structured fields and supported complete explicit performance table/room/status semantics. Known client controls filter existing cards.',emptyResultRule:'Unexplained empty programme rejected; filtered empty bounds require complete unfiltered listing inventory and all overlapping required details. No current zero-programme layout established.',maxRequests:200,maxDurationMs:300000}],
 providers:[{schemaVersion:1,id:'provider:tempodrom',venueId:'venue:tempodrom',sourceIds:[SOURCE],locationIds,state:'enabled',blockedReason:null,coverageContractVersion:VERSION,acceptanceUnit:'whole-provider',fixturePaths:['apps/event-collector/tests/fixtures/tempodrom/manifest.json']}],
});
