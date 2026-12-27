// Fixed shared adapter template venue-install-v1. Generated source remains exact.
import raw from './bundle.json' with {type:'json'};
import {VenueBundleResponseSchema} from '../../../maintenance/venue-contract.js';
import {createGeneratedAdapter,generatedRuntimeContractHash,generatedVenueRegistry} from '../../../maintenance/venue-runtime.js';
import {canonical,digest} from '../../../maintenance/venue-data.js';
import installation from './installation.json' with {type:'json'};
export const bundle=VenueBundleResponseSchema.parse(raw);
if(installation.bundleHash!==digest(canonical(bundle))||installation.runtimeContractHash!==generatedRuntimeContractHash(installation.helperClosureHash))throw Error('Reviewed installation/runtime mismatch');
export const registry=generatedVenueRegistry(bundle);
export const adapter=createGeneratedAdapter(bundle);
