import {ProviderRegistrySchema,type ProviderRegistry} from '@raus-in-berlin/events';
import {heimathafenRegistry} from './heimathafen-neukoelln/definition.js';
import {schokoladenRegistry} from './schokoladen/definition.js';
import {cassiopeiaRegistry} from './cassiopeia/definition.js';
import {pfefferbergRegistry} from './pfefferberg-theater/definition.js';
import {kesselhausRegistry} from './kesselhaus/definition.js';
import {badehausRegistry} from './badehaus/definition.js';
import {astraRegistry} from './astra-kulturhaus/definition.js';
import {tempodromRegistry} from './tempodrom/definition.js';
import {columbiahalleRegistry} from './columbiahalle/definition.js';
import {comedyCafeRegistry} from './comedy-cafe-berlin/definition.js';
const combine=(fragments:ProviderRegistry[])=>ProviderRegistrySchema.parse({schemaVersion:1,venues:fragments.flatMap(f=>f.venues),locations:fragments.flatMap(f=>f.locations),sources:fragments.flatMap(f=>f.sources),providers:fragments.flatMap(f=>f.providers)});
/** Explicit accepted fragments for compatible planning; importing this does not activate production defaults. */
export const milestoneTwoBaseRegistry=combine([heimathafenRegistry,schokoladenRegistry,cassiopeiaRegistry,pfefferbergRegistry,kesselhausRegistry,badehausRegistry,astraRegistry,tempodromRegistry]);
export const milestoneTwoAdditionRegistry=combine([columbiahalleRegistry,comedyCafeRegistry]);
export const milestoneTwoCandidateRegistry=combine([milestoneTwoBaseRegistry,milestoneTwoAdditionRegistry]);
