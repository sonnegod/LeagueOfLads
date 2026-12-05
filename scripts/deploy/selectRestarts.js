// Chooses which PM2 processes a deploy must restart, so a change only restarts
// the processes that load the changed code (inhouse bots keep their lobbies).
//
// Usage: pm2 jlist | node scripts/deploy/selectRestarts.js <deployed-revision> <new-revision>
// Prints one process name per line on stdout and the reasons on stderr.
// An empty or unknown deployed revision restarts every process in this checkout.
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, realpathSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const SCRIPT_EXTENSIONS = new Set(['.js', '.mjs']);
const SPECIFIER_PATTERNS = [
  /\bfrom\s*['"]([^'"]+)['"]/g,                                // import/export ... from '...'
  /\bimport\s*['"]([^'"]+)['"]/g,                              // import '...'
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,                       // import('...')
  /\bnew URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url/g,   // spawned scripts, schema/data files
];
// Changed dependencies affect every process.
const DEPENDENCY_FILES = new Set(['package.json', 'package-lock.json']);
// Files that no PM2 process loads unless the import graph says otherwise: the
// separately built frontend, tests, docs, CI and cron shell scripts.
const NOT_LOADED = [/^client\//, /^tests\//, /^\.github\//, /\.md$/i, /\.sh$/, /^\.gitignore$/, /^\.env\.example$/];

const toRepoPath = (root, file) => path.relative(root, file).split(path.sep).join('/');
const insideRepo = (root, file) => {
  const relative = path.relative(root, file);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
};

function resolveSpecifier(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

// Every repository file reachable from the entry through relative references.
export function dependencyGraph(root, entry) {
  const seen = new Set();
  const pending = [entry];
  while (pending.length) {
    const file = pending.pop();
    if (!insideRepo(root, file)) continue;
    const repoPath = toRepoPath(root, file);
    if (seen.has(repoPath)) continue;
    seen.add(repoPath);
    if (!SCRIPT_EXTENSIONS.has(path.extname(file))) continue;
    const source = readFileSync(file, 'utf8');
    for (const pattern of SPECIFIER_PATTERNS) {
      for (const [, specifier] of source.matchAll(pattern)) {
        if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
        const resolved = resolveSpecifier(file, specifier);
        if (resolved) pending.push(resolved);
      }
    }
  }
  return seen;
}

function canonical(file) {
  try {return realpathSync(file);} catch {return path.resolve(file);}
}

// processes: [{name, script}] with absolute script paths.
// changedFiles: repository paths, or null when the deployed revision is unknown.
export function selectRestarts({root, processes, changedFiles}) {
  root = canonical(root);
  const local = [];
  for (const proc of processes) {
    const script = canonical(proc.script);
    if (insideRepo(root, script) && !local.some(p => p.name === proc.name)) {
      local.push({name: proc.name, script});
    }
  }
  // `pm2 restart all` always restarted something; never silently restart nothing
  // because PM2's script paths stopped matching this checkout.
  if (!local.length) throw new Error(`No PM2 process runs a script inside ${root}; check the PM2 registrations.`);
  const everything = reason => ({restart: local.map(p => p.name), reasons: [reason]});
  if (changedFiles === null) return everything('No previous deployed revision; restarting all processes.');
  const dependencies = changedFiles.filter(file => DEPENDENCY_FILES.has(file));
  if (dependencies.length) return everything(`Dependencies changed (${dependencies.join(', ')}); restarting all processes.`);

  const graphs = local.map(proc => ({...proc, files: dependencyGraph(root, proc.script)}));
  const unknown = changedFiles.filter(file => !graphs.some(g => g.files.has(file))
    && !SCRIPT_EXTENSIONS.has(path.extname(file)) && !NOT_LOADED.some(pattern => pattern.test(file)));
  if (unknown.length) return everything(`Changed files may be read at runtime (${unknown.join(', ')}); restarting all processes.`);

  const restart = [], reasons = [];
  for (const graph of graphs) {
    const touched = changedFiles.filter(file => graph.files.has(file));
    if (!touched.length) continue;
    restart.push(graph.name);
    reasons.push(`${graph.name}: ${touched.slice(0, 5).join(', ')}${touched.length > 5 ? ` and ${touched.length - 5} more` : ''}`);
  }
  if (!restart.length) reasons.push('No running process loads the changed files; nothing to restart.');
  return {restart, reasons};
}

// PM2 can print notices such as "[PM2] Spawning PM2 daemon" around its JSON,
// which itself is a single line.
export function parsePm2List(text) {
  for (const line of text.split(/\r?\n/).reverse()) {
    if (!line.trim().startsWith('[')) continue;
    let list;
    try {list = JSON.parse(line);} catch {continue;}
    if (!Array.isArray(list)) continue;
    return list.filter(entry => entry?.name && entry.pm2_env?.pm_exec_path)
      .map(entry => ({name: entry.name, script: entry.pm2_env.pm_exec_path}));
  }
  throw new Error('pm2 jlist did not return a process list');
}

function changedSince(root, base, head) {
  if (!base) return null;
  try {
    execFileSync('git', ['cat-file', '-e', `${base}^{commit}`], {cwd: root, stdio: 'ignore'});
  } catch {
    return null;
  }
  return execFileSync('git', ['diff', '--name-only', '--no-renames', base, head], {cwd: root, encoding: 'utf8'})
    .split('\n').map(line => line.trim()).filter(Boolean);
}

if (process.argv[1] && canonical(process.argv[1]) === canonical(fileURLToPath(import.meta.url))) {
  const [base = '', head = 'HEAD'] = process.argv.slice(2);
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const processes = parsePm2List(readFileSync(0, 'utf8'));
  const {restart, reasons} = selectRestarts({root, processes, changedFiles: changedSince(root, base, head)});
  for (const reason of reasons) console.error(reason);
  if (restart.length) console.log(restart.join('\n'));
}
