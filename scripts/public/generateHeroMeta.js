import { openPublicDataStores, closePublicDataStores } from '../../publicDatabase.js';
import { refreshGlobalHeroMeta } from '../../config/globalHeroMeta.js';
import { fetchOpenDota } from '../../config/openDotaClient.js';

const stores = openPublicDataStores();
try {
  console.log(JSON.stringify(await refreshGlobalHeroMeta(stores.publicDb,
    { fetchImpl: (url, options) => fetchOpenDota(url, { ...options, db: stores.ladsDb }) })));
} catch (error) {
  console.error(`Global hero statistics unavailable: ${error.message}`);
  process.exitCode = 1;
} finally { closePublicDataStores(stores); }
