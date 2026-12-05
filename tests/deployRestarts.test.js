import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parsePm2List, selectRestarts} from '../scripts/deploy/selectRestarts.js';

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'lol-deploy-'));
  const files = {
    'index.js': "import routes from './routes.js';\nimport './middleware';",
    'middleware/index.js': 'export default 1;',
    'routes.js': "import {\n  points\n} from './client/src/utils/points.js';\nconst calendar = new URL('./data/calendar.json', import.meta.url);",
    'client/src/utils/points.js': 'export const points = 1;',
    'client/src/App.jsx': "import {points} from './utils/points.js';",
    'data/calendar.json': '[]',
    'data/unused.json': '[]',
    'inhouses/run.js': "import {Store} from './store.js';",
    'inhouses/store.js': 'export class Store {}',
    'results.js': "const child = new URL('./scripts/child.js', import.meta.url);",
    'scripts/child.js': "const lib = await import('../lib.js');",
    'lib.js': 'export default 1;',
    'scripts/cron.js': "import '../lib.js';",
  };
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    writeFileSync(path.join(root, file), source);
  }
  const processes = [
    {name: 'web', script: path.join(root, 'index.js')},
    {name: 'web', script: path.join(root, 'index.js')}, // cluster instances share a name
    {name: 'inhouse', script: path.join(root, 'inhouses/run.js')},
    {name: 'results', script: path.join(root, 'results.js')},
    {name: 'other-app', script: path.join(tmpdir(), 'elsewhere', 'app.js')},
  ];
  return {root, processes, cleanup: () => rmSync(root, {recursive: true, force: true})};
}

test('restarts only the processes whose import graph contains a changed file', t => {
  const {root, processes, cleanup} = fixture();
  t.after(cleanup);
  const restarts = changedFiles => selectRestarts({root, processes, changedFiles}).restart;

  assert.deepEqual(restarts(['inhouses/store.js']), ['inhouse']);
  assert.deepEqual(restarts(['middleware/index.js']), ['web']);
  // Frontend files the server imports still restart it; spawned and dynamically imported files count.
  assert.deepEqual(restarts(['client/src/utils/points.js']), ['web']);
  assert.deepEqual(restarts(['lib.js']), ['results']);
  assert.deepEqual(restarts(['data/calendar.json']), ['web']);
  assert.deepEqual(restarts(['routes.js', 'inhouses/store.js']), ['web', 'inhouse']);
});

test('frontend-only, docs, tests and cron-script changes restart nothing', t => {
  const {root, processes, cleanup} = fixture();
  t.after(cleanup);
  const result = selectRestarts({root, processes, changedFiles:
    ['client/src/App.jsx', 'README.md', 'tests/a.test.js', '.github/workflows/deploy.yml', 'nightlyRun.sh', 'scripts/cron.js']});
  assert.deepEqual(result.restart, []);
  assert.match(result.reasons[0], /nothing to restart/);
});

test('unknown history, dependency changes and unreferenced runtime files restart every local process', t => {
  const {root, processes, cleanup} = fixture();
  t.after(cleanup);
  const all = ['web', 'inhouse', 'results'];
  assert.deepEqual(selectRestarts({root, processes, changedFiles: null}).restart, all);
  assert.deepEqual(selectRestarts({root, processes, changedFiles: ['package-lock.json']}).restart, all);
  const unknown = selectRestarts({root, processes, changedFiles: ['data/unused.json']});
  assert.deepEqual(unknown.restart, all);
  assert.match(unknown.reasons[0], /data\/unused\.json/);
});

test('fails instead of restarting nothing when no PM2 process runs from this checkout', t => {
  const {root, processes, cleanup} = fixture();
  t.after(cleanup);
  const outside = processes.filter(proc => proc.name === 'other-app');
  assert.throws(() => selectRestarts({root, processes: outside, changedFiles: ['routes.js']}), /No PM2 process/);
  assert.throws(() => selectRestarts({root, processes: [], changedFiles: null}), /No PM2 process/);
});

test('reads PM2 process lists that are surrounded by PM2 notices', () => {
  const list = parsePm2List(`[PM2] Spawning PM2 daemon with pm2_home=/root/.pm2\r\n[PM2] PM2 Successfully daemonized\r\n${JSON.stringify([
    {name: 'web', pm2_env: {pm_exec_path: '/srv/app/index.js'}},
    {name: 'broken', pm2_env: {}},
  ])}\n`);
  assert.deepEqual(list, [{name: 'web', script: '/srv/app/index.js'}]);
  assert.deepEqual(parsePm2List('[]'), []);
  assert.throws(() => parsePm2List('[PM2] daemon not running'), /process list/);
});
