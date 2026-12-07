import type {z} from 'zod';
import type {SourceOccurrenceSchema,SourceOutcomeSchema,Availability,Lifecycle} from '@raus-in-berlin/events';
import type {MaintenanceStore} from '../../src/maintenance/candidates.js';
import type {VenueBundleResponseSchema,ReplayInputSchema} from '../../src/maintenance/venue-contract.js';
import type {orchestrateVenueWorker} from '../../src/maintenance/venue-worker.js';
type Input=z.input<typeof ReplayInputSchema>;
type Wire=Input['responses'][number];
type Observation=z.input<typeof SourceOccurrenceSchema>;
export interface SyntheticRow {key:string;title:string;date:string;availability:Availability;lifecycle:Lifecycle;}
export interface SyntheticScenario {id:string;split:'training'|'held-out'|'changed-layout'|'previous-good';productionGroup:string;responses:Wire[];previous:Input['previous'];expected:{source:z.input<typeof SourceOutcomeSchema>;requests:{url:string;kind:'page'|'month'|'detail';representation:'html'|'json'|null;reason:string|null}[]};}
export const home:string;
export const now:string;
export function hash(text:string):string;
export function syntheticTransition(input:any,helpers:any):any;
export function syntheticBundle():z.input<typeof VenueBundleResponseSchema>;
export function row(key:string,title:string,date?:string,availability?:Availability,lifecycle?:Lifecycle):SyntheticRow;
export function response(url:string,data:unknown,representation?:'html'|'json'|null):Wire;
export function expectedObservation(row:SyntheticRow,page:Wire,referenceTime?:string,runId?:string,first?:string):Observation;
export function expectedValue(responses:Wire[],observations:Observation[],options?:unknown):SyntheticScenario['expected'];
export function scenarios():SyntheticScenario[];
export function scenarioInput(scenario:SyntheticScenario):Input;
export function syntheticWorker(options:{orchestrateVenueWorker:typeof orchestrateVenueWorker;store:MaintenanceStore;root:string}):Promise<{request:unknown;result:Awaited<ReturnType<typeof orchestrateVenueWorker>>;modelCalls:number;sourceCalls:number;modelInputs:string[]}>;
