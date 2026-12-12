import {ProviderRegistrySchema,type ProviderRegistry} from '@raus-in-berlin/events';
import {lidoRegistry} from './lido/definition.js';
import {privatclubRegistry} from './privatclub/definition.js';
import {columbiaTheaterRegistry} from './columbia-theater/definition.js';
import {biNuuRegistry} from './bi-nuu/definition.js';
import {gretchenRegistry} from './gretchen/definition.js';
import {milestoneTwoCandidateRegistry} from './milestone-two-candidate.js';
const combine=(fragments:ProviderRegistry[])=>ProviderRegistrySchema.parse({schemaVersion:1,venues:fragments.flatMap(f=>f.venues),locations:fragments.flatMap(f=>f.locations),sources:fragments.flatMap(f=>f.sources),providers:fragments.flatMap(f=>f.providers)});
/** Fixed reviewed ten-provider baseline; production activation is a separate operation. */
export const milestoneThreeBaseRegistry=milestoneTwoCandidateRegistry;
export const milestoneThreeAdditionRegistry=combine([lidoRegistry,privatclubRegistry,columbiaTheaterRegistry,biNuuRegistry,gretchenRegistry]);
export const milestoneThreeCandidateRegistry=combine([milestoneThreeBaseRegistry,milestoneThreeAdditionRegistry]);
