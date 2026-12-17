// Cap sans serveur : la logique de server.py, appliquée aux fichiers d'un dépôt GitHub.
// Toute modification de l'une doit être reportée dans l'autre (test : iphone/test.js).
'use strict';

function createBackend({repo, token, fetcher = (...a) => fetch(...a), now = () => new Date()}) {
  const API = 'https://api.github.com';
  const INBOX = 'À classer', MAIN = '60_perso/taches.md', CATEGORIES = '80_dashboard/categories.json';
  const EXCLUDED = ['60_perso/domaines/routines/', '60_perso/archive/'];
  const TOP = /^([-*] \[)([ xX])(\]\s+)(.*)$/, SUB = /^\s+[-*] \[([ xX])\]\s+(.*)$/, HEADING = /^(#{1,6})\s+(.*?)\s*$/;
  const DATE = '\\s*(\\d{4}-\\d{2}-\\d{2})';
  const FIELDS = {when: '⏳\\uFE0F?' + DATE, due: '📅\\uFE0F?' + DATE, done_on: '✅\\uFE0F?' + DATE,
    repeat: '🔁\\uFE0F?\\s*([a-zA-Z0-9 ,!]+?)(?=\\s*(?:[^a-zA-Z0-9 ,!]|$))'};
  const PRIO = /\s*(⏫|🔽|🔺|🔼|⏬)️?/gu;
  const KEPT = /\s*(?:(?:➕|🛫)️?\s*\d{4}-\d{2}-\d{2}|(?:🆔|⛔)️?\s*[\p{L}\p{N}_,-]+|\^[\p{L}\p{N}_-]+\s*$)/gu;
  const TAG = /(?<=^|\s)#([\p{L}_][\p{L}\p{N}_/-]*)/gu;
  const REPEAT = /^every (?:(\d+) )?(day|week|month|year)s?( when done)?$/;

  let files = new Map(), head = null, tree = null, branch = null, undoStack = [];
  const blobs = new Map();

  class Refused extends Error {}
  const fail = m => { throw new Refused(m); };

  // ---------- GitHub ----------
  async function api(path, body, method) {
    const r = await fetcher(`${API}/repos/${repo}${path}`, {
      method: method || (body ? 'POST' : 'GET'), cache: 'no-store',
      headers: {Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json'},
      body: body && JSON.stringify(body)});
    if (!r.ok) {
      const e = new Error({401: 'Clé GitHub refusée ou expirée', 403: 'GitHub refuse : droits de la clé ou quota', 404: 'Dépôt introuvable pour cette clé'}[r.status] || `GitHub : erreur ${r.status}`);
      e.status = r.status;
      throw e;
    }
    return r.json();
  }
  const decode = b64 => new TextDecoder('utf-8', {ignoreBOM: true}).decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), c => c.charCodeAt(0)));
  const wanted = p => p === CATEGORIES || (p.startsWith('60_perso/') && p.endsWith('.md') && !p.split('/').pop().startsWith('.'));
  let allPaths = [];

  async function load() {
    branch ||= (await api('')).default_branch;
    const sha = (await api(`/git/ref/heads/${branch}`)).object.sha;
    if (sha === head) return;
    const commit = await api(`/git/commits/${sha}`);
    const listing = await api(`/git/trees/${commit.tree.sha}?recursive=1`);
    if (listing.truncated) fail('Coffre trop gros pour être listé');
    const next = new Map();
    await Promise.all(listing.tree.filter(e => e.type === 'blob' && wanted(e.path)).map(async e => {
      if (!blobs.has(e.sha)) blobs.set(e.sha, decode((await api(`/git/blobs/${e.sha}`)).content));
      next.set(e.path, blobs.get(e.sha));
    }));
    allPaths = listing.tree.map(e => e.path);
    files = next; head = sha; tree = commit.tree.sha;
  }

  // Un seul commit, et seulement si personne n'a poussé entre-temps (force: false)
  async function push(changes) {
    const entries = [...changes].map(([path, content]) => content === null ? {path, mode: '100644', type: 'blob', sha: null} : {path, mode: '100644', type: 'blob', content});
    const t = await api('/git/trees', {base_tree: tree, tree: entries});
    const c = await api('/git/commits', {message: 'Cap iPhone : tâches', tree: t.sha, parents: [head]});
    await api(`/git/refs/heads/${branch}`, {sha: c.sha, force: false}, 'PATCH');
    head = c.sha; tree = t.sha;
    for (const [path, content] of changes) content === null ? files.delete(path) : files.set(path, content);
  }

  // ---------- Markdown ----------
  const split = text => text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const bare = l => l.replace(/[\r\n]+$/, '');
  const squeeze = s => String(s).split(/\s+/).filter(Boolean).join(' ');
  const plain = s => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = () => iso(now());
  const categories = () => files.has(CATEGORIES) ? JSON.parse(files.get(CATEGORIES)) : {};
  const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const guess = text => Object.entries(categories()).find(([, words]) => words.some(w => new RegExp('\\b' + escape(plain(w))).test(plain(text))))?.[0] || INBOX;

  function parseLine(raw) {
    let text = raw;
    const task = {};
    for (const [key, source] of Object.entries(FIELDS)) {
      const m = new RegExp(source, 'u').exec(text);
      task[key] = m ? m[1].trim() : '';
      text = text.replace(new RegExp(source, 'gu'), '');
    }
    task.prio = [...text.matchAll(PRIO)][0]?.[1] || '';
    text = text.replace(PRIO, '');
    const kept = [...text.matchAll(KEPT)].map(m => m[0].trim());
    text = text.replace(KEPT, '');
    task.tags = [...text.matchAll(TAG)].map(m => m[1]);
    task.title = squeeze(text.replace(TAG, ''));
    task.kept = kept.sort((a, b) => a.startsWith('^') - b.startsWith('^'));
    return task;
  }
  function buildLine(t) {
    const kept = t.kept || [];
    return [t.title, ...t.tags.map(g => '#' + g), ...kept.filter(k => !k.startsWith('^')), t.prio,
      t.repeat && `🔁 ${t.repeat}`, t.when && `⏳ ${t.when}`, t.due && `📅 ${t.due}`, t.done_on && `✅ ${t.done_on}`,
      ...kept.filter(k => k.startsWith('^'))].filter(Boolean).join(' ');
  }
  const indented = l => (l[0] === ' ' || l[0] === '\t') && l.trim() !== '';
  function blocks(lines) {
    const out = [];
    let heading = '', i = 0;
    while (i < lines.length) {
      const h = HEADING.exec(bare(lines[i]));
      if (h) heading = h[1].length > 1 ? h[2] : '';
      const m = TOP.exec(bare(lines[i]));
      if (!m || !m[4].trim()) { i++; continue; }
      let end = i + 1;
      while (end < lines.length && indented(lines[end])) end++;
      out.push([i, end, heading]);
      i = end;
    }
    return out;
  }
  function readTask(file, lines, start, end, heading) {
    const m = TOP.exec(bare(lines[start])), task = parseLine(m[4]), notes = [], checklist = [];
    for (let line of lines.slice(start + 1, end)) {
      line = bare(line);
      const sub = SUB.exec(line);
      sub ? checklist.push({done: sub[1] !== ' ', text: sub[2]}) : notes.push(line.trim());
    }
    return Object.assign(task, {file, line: start, heading, done: m[2] !== ' ', block: lines.slice(start, end).join(''), notes: notes.join('\n'), checklist});
  }
  function place(lines, category, block) {
    if (lines.length && !lines.at(-1).endsWith('\n')) lines[lines.length - 1] += '\n';
    const start = lines.findIndex(l => l.trim() === `## ${category}`);
    if (start < 0) {
      if (lines.length && lines.at(-1).trim()) lines.push('\n');
      lines.push(`## ${category}\n`, ...block);
      return lines;
    }
    let end = lines.findIndex((l, i) => i > start && /^#{1,2}\s/.test(l));
    if (end < 0) end = lines.length;
    while (end > start + 1 && !lines[end - 1].trim()) end--;
    lines.splice(end, 0, ...block);
    return lines;
  }
  function persoFiles() {
    const order = (a, b) => { const x = a.split('/'), y = b.split('/'); for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; return x.length - y.length; };
    const others = [...files.keys()].filter(p => p !== MAIN && p !== CATEGORIES && !EXCLUDED.some(e => p.startsWith(e))).sort(order);
    return files.has(MAIN) ? [MAIN, ...others] : others;
  }
  function title(file) {
    const m = /^# (.+)$/m.exec(files.get(file));
    return m ? m[1].replace(/\r$/, '') : file.split('/').pop().replace(/\.md$/, '');
  }

  function state() {
    const names = Object.keys(categories()), tasks = [], projects = [];
    for (const rel of persoFiles()) {
      const lines = split(files.get(rel));
      const found = blocks(lines).map(b => readTask(rel, lines, ...b));
      if (rel === MAIN) {
        for (const t of found) { t.area = names.includes(t.heading) ? t.heading : INBOX; t.heading = ''; if (t.area === INBOX) t.suggest = guess(t.title); }
      } else {
        const isProject = rel.startsWith('60_perso/projets/');
        if (!found.length && !isProject) continue;
        const used = new Set([...found.map(t => t.heading), 'Next actions']);
        const headings = lines.map(l => HEADING.exec(bare(l))).filter(m => m && m[1].length === 2 && used.has(m[2])).map(m => m[2]);
        projects.push({file: rel, title: title(rel), headings: isProject ? headings : []});
      }
      tasks.push(...found);
    }
    return {today: today(), areas: names, projects, tasks, undo: undoStack.length};
  }

  // ---------- Modifications ----------
  function makeEdit() {
    const edited = new Map();
    const lines = rel => {
      if (!edited.has(rel)) {
        if (rel !== MAIN && !persoFiles().includes(rel)) fail('Fichier inconnu');
        edited.set(rel, files.has(rel) ? split(files.get(rel)) : ['---\n', 'tags: [perso]\n', '---\n', '\n', '# Tâches perso\n']);
      }
      return edited.get(rel);
    };
    const find = ref => {
      const l = lines(ref.file);
      const same = blocks(l).filter(([s, e]) => l.slice(s, e).join('') === ref.block);
      const exact = same.filter(b => b[0] === ref.line);
      if (exact.length || same.length === 1) return (exact.length ? exact : same)[0];
      fail('La note a changé entre-temps, liste rechargée');
    };
    return {edited, lines, find};
  }
  function validDate(v) {
    if (!v) return '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || iso(new Date(v + 'T12:00')) !== v) fail('Date invalide');
    return v;
  }
  function applyChanges(task, c) {
    if ('title' in c) {
      const typed = parseLine(squeeze(c.title));
      if (!typed.title) fail('Tâche vide');
      task.title = typed.title;
      task.tags = [...task.tags, ...typed.tags.filter(g => !task.tags.includes(g))];
    }
    if ('tags' in c) task.tags = squeeze(String(c.tags).replace(/,/g, ' ')).split(' ').map(w => w.replace(/^#+/, '')).filter(w => new RegExp('^#[\\p{L}_][\\p{L}\\p{N}_/-]*$', 'u').test('#' + w));
    for (const k of ['when', 'due']) if (k in c) task[k] = validDate(c[k]);
    if ('repeat' in c) {
      const rule = squeeze(c.repeat);
      if (rule && rule !== task.repeat && !REPEAT.test(rule)) fail('Répétition non reconnue');
      task.repeat = rule;
    }
    if ('prio' in c) { if (!['', '⏫', '🔽'].includes(c.prio)) fail('Priorité inconnue'); task.prio = c.prio; }
    if ('evening' in c) task.tags = [...task.tags.filter(g => g !== 'soir'), ...(c.evening ? ['soir'] : [])];
  }
  const renderBlock = t => [`- [${t.done ? 'x' : ' '}] ${buildLine(t)}\n`,
    ...t.notes.split(/\r?\n/).filter(n => n.trim()).map(n => `\t${n.trimEnd()}\n`),
    ...t.checklist.filter(c => squeeze(c.text)).map(c => `\t- [${c.done ? 'x' : ' '}] ${squeeze(c.text)}\n`)];

  function insert(lines, rel, heading, block) {
    if (rel === MAIN) return place(lines, heading || INBOX, block);
    if (heading) return place(lines, heading, block);
    if (lines.length && !lines.at(-1).endsWith('\n')) lines[lines.length - 1] += '\n';
    const found = blocks(lines), loose = found.filter(b => !b[2]);
    if (!loose.length && lines.some(l => l.trim() === '## Next actions')) return place(lines, 'Next actions', block);
    const first = lines.findIndex(l => /^##\s/.test(l));
    if (loose.length) lines.splice(loose.at(-1)[1], 0, ...block);
    else if (first >= 0) lines.splice(first, 0, ...block, '\n');
    else lines.push(...(lines.length && lines.at(-1).trim() ? ['\n'] : []), ...block);
    return lines;
  }
  function destination(d) {
    if ('area' in d) {
      if (d.area !== INBOX && !Object.keys(categories()).includes(d.area)) fail('Domaine inconnu');
      return [MAIN, d.area];
    }
    return [d.file, squeeze(d.heading || '')];
  }
  function add(body, edit) {
    for (const text of String(body.text).split(/\r?\n/)) {
      if (!text.trim()) continue;
      const task = parseLine(squeeze(text));
      if (/^[!~]/.test(task.title)) { task.prio = task.title[0] === '!' ? '⏫' : '🔽'; task.title = task.title.replace(/^[!~ ]+/, ''); }
      if (!task.title) fail('Tâche vide');
      Object.assign(task, {done: false, notes: '', checklist: []});
      applyChanges(task, body.set || {});
      const [rel, heading] = destination(body.dest || {area: INBOX});
      insert(edit.lines(rel), rel, heading, renderBlock(task));
    }
  }
  function nextDate(value, count, unit) {
    const d = new Date(value + 'T12:00');
    if (unit === 'day' || unit === 'week') { d.setDate(d.getDate() + count * (unit === 'week' ? 7 : 1)); return iso(d); }
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + count * (unit === 'year' ? 12 : 1));
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    return iso(d);
  }
  function following(task) {
    const m = REPEAT.exec(task.repeat);
    if (!m) fail(`Répétition « ${task.repeat} » : coche-la dans Obsidian`);
    const count = +(m[1] || 1), unit = m[2], whenDone = m[3];
    const next = {...task, done: false, done_on: '', kept: task.kept.filter(k => !k.startsWith('🆔') && !k.startsWith('^')),
      checklist: task.checklist.map(c => ({...c, done: false}))};
    const main = task.due || task.when;
    const target = nextDate(whenDone || !main ? today() : main, count, unit);
    if (!main) return {...next, when: target};
    const days = (a, b) => Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 864e5);
    const shift = days(main, target);
    for (const k of ['when', 'due']) if (task[k]) next[k] = nextDate(task[k], shift, 'day');
    return next;
  }
  function update(body, edit) {
    const [start, end] = edit.find(body.ref), rel = body.ref.file, lines = edit.lines(rel);
    const heading = blocks(lines).find(b => b[0] === start)[2];
    const task = readTask(rel, lines, start, end, heading), original = lines.slice(start, end);
    if (body.delete) return void lines.splice(start, end - start);
    const changes = body.set || {};
    applyChanges(task, changes);
    for (const k of ['notes', 'checklist']) if (k in changes) task[k] = changes[k];
    let copy = null;
    if ('done' in changes && !!changes.done !== task.done) {
      task.done = !!changes.done;
      task.done_on = task.done ? today() : '';
      if (task.done && task.repeat) copy = following(task);
    }
    let block = renderBlock(task);
    if (!('notes' in changes) && !('checklist' in changes)) block = [block[0], ...original.slice(1)];
    block[block.length - 1] = bare(block.at(-1)) + '\n';
    if (body.dest) {
      lines.splice(start, end - start);
      const [to, toHeading] = destination(body.dest);
      insert(edit.lines(to), to, toHeading, block);
    } else {
      lines.splice(start, end - start, ...block);
      if (copy) lines.splice(start, 0, ...renderBlock(copy));
    }
  }
  function newProject(body, edit) {
    const name = squeeze(body.title);
    const slug = plain(name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!slug) fail('Nom de projet vide');
    if (allPaths.some(p => p.split('/').pop() === slug + '.md')) fail('Une note porte déjà ce nom');
    const rel = `60_perso/projets/${slug}.md`, index = '60_perso/_index-perso.md';
    edit.edited.set(rel, ['---\n', 'tags: [perso]\n', 'statut: encours\n', '---\n', '\n', `# ${name}\n`]);
    if (files.has(index)) edit.edited.set(index, place(split(files.get(index)), 'Projets', [`- [[${slug}]] — ${name} (encours)\n`]));
  }
  function sortInbox(body, edit) {
    const lines = edit.lines(MAIN);
    const moves = body.moves.filter(m => m.ref.file === MAIN).map(m => [...edit.find(m.ref).slice(0, 2), destination({area: m.area})[1]]);
    const cut = moves.map(([s, e, area]) => [lines.slice(s, e), area]);
    for (const [s, e] of [...moves].sort((a, b) => b[0] - a[0])) lines.splice(s, e - s);
    for (const [block, area] of cut) { block[block.length - 1] = bare(block.at(-1)) + '\n'; place(lines, area, block); }
  }
  const ROUTES = {'/api/sort': sortInbox, '/api/add': add, '/api/update': update, '/api/project': newProject};

  async function run(url, body) {
    await load();
    if (url === '/api/state') return state();
    if (url === '/api/undo') {
      const step = undoStack.at(-1);
      if (!step) fail('Rien à annuler');
      if (step.some(([p, , after]) => files.get(p) !== after)) { undoStack = []; fail('La note a été modifiée ailleurs : annulation impossible'); }
      await push(new Map(step.map(([p, before]) => [p, before])));
      undoStack.pop();
      return state();
    }
    if (!ROUTES[url]) fail('Action indisponible sur iPhone');
    const edit = makeEdit();
    ROUTES[url](body, edit);
    const changes = new Map(), step = [];
    for (const [path, lines] of edit.edited) {
      const after = lines.join(''), before = files.has(path) ? files.get(path) : null;
      if (after !== before) { changes.set(path, after); step.push([path, before, after]); }
    }
    if (changes.size) {
      await push(changes);
      undoStack = [...undoStack, step].slice(-50);
    }
    return state();
  }

  // Si le Mac a poussé pendant l'écriture, on relit et on rejoue : find() refuse si la tâche a changé
  return async function backend(url, body) {
    for (let attempt = 0; ; attempt++) {
      try { return await run(url, body); }
      catch (e) { if (e.status !== 422 || attempt >= 2) throw e; head = null; }
    }
  };
}

if (typeof module !== 'undefined') module.exports = {createBackend};
