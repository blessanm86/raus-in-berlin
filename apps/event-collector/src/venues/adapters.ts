import {heimathafenAdapter} from './heimathafen-neukoelln/adapter.js';
import {schokoladenAdapter} from './schokoladen/adapter.js';
import {cassiopeiaAdapter} from './cassiopeia/adapter.js';
import {pfefferbergAdapter} from './pfefferberg-theater/adapter.js';
import {kesselhausAdapter} from './kesselhaus/adapter.js';
import {badehausAdapter} from './badehaus/adapter.js';
import {astraAdapter} from './astra-kulturhaus/adapter.js';
import {columbiahalleAdapter} from './columbiahalle/adapter.js';
import {comedyCafeAdapter} from './comedy-cafe-berlin/adapter.js';
import {lidoAdapter} from './lido/adapter.js';
import {privatclubAdapter} from './privatclub/adapter.js';
import {columbiaTheaterAdapter} from './columbia-theater/adapter.js';
import {biNuuAdapter} from './bi-nuu/adapter.js';
import {gretchenAdapter} from './gretchen/adapter.js';

const baseAdapters={[heimathafenAdapter.definition.id]:heimathafenAdapter,[schokoladenAdapter.definition.id]:schokoladenAdapter,[cassiopeiaAdapter.definition.id]:cassiopeiaAdapter,[pfefferbergAdapter.definition.id]:pfefferbergAdapter,[kesselhausAdapter.definition.id]:kesselhausAdapter,[badehausAdapter.definition.id]:badehausAdapter,[astraAdapter.definition.id]:astraAdapter,[columbiahalleAdapter.definition.id]:columbiahalleAdapter,[comedyCafeAdapter.definition.id]:comedyCafeAdapter};
export const milestoneThreeAdditionAdapters=Object.fromEntries([lidoAdapter,privatclubAdapter,columbiaTheaterAdapter,biNuuAdapter,gretchenAdapter].map(a=>[a.definition.id,a]));
export const productionAdapters={...baseAdapters,...milestoneThreeAdditionAdapters};
