import { Store, getLimits } from './data.js';

// Both package entry points import this module. The build shares this exact
// store so compiled updates use the same ownership boundary as ordinary recipes.
export const defaultStore = new Store(getLimits());
