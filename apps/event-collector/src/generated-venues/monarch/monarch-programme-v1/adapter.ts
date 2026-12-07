// Fixed shared adapter template venue-install-v1. Generated source remains exact.
import raw from './bundle.json' with {type:'json'};
import {randomUUID} from 'node:crypto';
import {VenueBundleResponseSchema} from '../../../maintenance/venue-contract.js';
import {createGeneratedAdapter,generatedRuntimeContractHash} from '../../../maintenance/venue-runtime.js';
import {venueEngineHash} from '../../../maintenance/venue-engine.js';
import {canonical,digest} from '../../../maintenance/venue-data.js';
import installation from './installation.json' with {type:'json'};
export const bundle=VenueBundleResponseSchema.parse(raw);
export const registry=bundle.registry;
if(installation.bundleHash!==digest(canonical(bundle))||installation.engineHash!==venueEngineHash()||installation.runtimeContractHash!==generatedRuntimeContractHash())throw Error('Reviewed installation/runtime mismatch');
export const adapter=createGeneratedAdapter(bundle,{fresh:async()=>{const url='data:text/javascript;base64,'+Buffer.from(bundle.parser.code,'utf8').toString('base64')+'#'+randomUUID();const value=await import(url);if(typeof value.transition!=='function')throw Error('Transition export missing');return value.transition;}});
