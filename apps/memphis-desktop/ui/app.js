/* global mission, showUsage, skillLab */
'use strict';
const $ = (id) => document.getElementById(id);
const { invoke, Channel } = window.__TAURI__.core;
const paths = {
  plus: 'M12 5v14M5 12h14',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  layers: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  activity: 'M2 12h5l3-9 4.5 18 3-9H22',
  right: 'M9 5l7 7-7 7',
  left: 'M20 12H4m7-7-7 7 7 7',
  panel: 'M5 3.5h14q2 0 2 2v13q0 2-2 2H5q-2 0-2-2v-13q0-2 2-2zM9 4v16',
  refresh: 'M20 10a8.4 8.4 0 0 0-14-4L3 9m0-5v5h5m-4 5a8.4 8.4 0 0 0 14 4l3-3m0 5v-5h-5',
  keyboard:
    'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2zM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8',
  plan: 'M9 4h6v4H9zM8 6H5v15h14V6h-3M8 13l1.5 1.5L12 12m2 1h2M8 17h8',
  code: 'M7 6l-6 6 6 6m10-12 6 6-6 6M14 4l-4 16',
  box: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  chevron: 'M5 9l7 7 7-7',
  reason: 'm11 2 2.5 7.5L21 12l-7.5 2.5L11 22l-2.5-7.5L1 12l7.5-2.5zM19 2v5m-2.5-2.5h5',
  send: 'M12 20V4m-7 7 7-7 7 7',
  down: 'M12 4v16m-7-7 7 7 7-7',
  x: 'M6 6l12 12M6 18 18 6',
  chat: 'M3 11a9 8 0 1 1 5 7.2L3 20l1.4-4.6A7 7 0 0 1 3 11Z',
  stop: 'M6 6h12v12H6z',
  copy: 'M9 9h11v12H9zM5 15H3V3h11v2',
  check: 'm5 12 4 4L19 6',
};
const node = (tag, cls = '', text = '') => {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
};
const svg = (name, attrs) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};
function paint(el) {
  const vector = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  vector.append(svg('path', { d: paths[el.dataset.icon] }));
  el.replaceChildren(vector);
}
function icon(name) {
  const el = node('i');
  el.dataset.icon = name;
  paint(el);
  return el;
}
document.querySelectorAll('i[data-icon]').forEach(paint);

// A single static mesh of tilted loops, drawn locally at the display's resolution.
function artwork() {
  const orbit = $('orbit');
  for (let i = 0; i < 48; i++) {
    const t = i / 47,
      p = t * Math.PI * 2;
    const rx = 107 + 25 * Math.cos(p);
    const ry = 47 + 12 * Math.sin(p);
    orbit.append(
      svg('ellipse', {
        cx: 225,
        cy: 105,
        rx,
        ry,
        transform: 'rotate(' + (28 * Math.sin(p + 0.9) - 10) + ' 225 105)',
        fill: 'none',
        stroke: 'url(#wave)',
        'stroke-width': 0.85,
        opacity: 0.22 + 0.18 * Math.cos(p),
      }),
    );
  }
  for (let i = 0; i < 85; i++) {
    const a = 2.4 * i,
      r = Math.sqrt(i / 85);
    orbit.append(
      svg('circle', {
        cx: 225 + (131 + 93 * r) * Math.cos(a),
        cy: 105 + (64 + 40 * r) * Math.sin(a),
        r: i % 12 === 0 ? 1.55 : 0.75,
        fill: '#bcb2ff',
        opacity: 0.25 + (i % 5) * 0.1,
      }),
    );
  }
}
artwork();

const state = {
  view: 'chat',
  snapshot: null,
  session: null,
  titles: new Map(),
  models: [],
  model: 0,
  level: null,
  busy: false,
  loading: false,
  read: 0,
};
const model = () => state.models[state.model];
const levels = {
  none: 'Wyłączone',
  low: 'Niskie',
  medium: 'Średnie',
  high: 'Wysokie',
  xhigh: 'Bardzo wysokie',
  max: 'Maksymalne',
};
const providerName = (id) =>
  ({
    minimax: 'MiniMax',
    ollama: 'Ollama',
    deepseek: 'DeepSeek',
    'local-fallback': 'Tryb diagnostyczny',
    'openai-codex': 'OpenAI Codex',
  })[id] || id;
function modelName(m) {
  return m.model === 'DeepSeek-Flash'
    ? 'DeepSeek V4.1 Flash'
    : m.model === 'local-fallback-v0'
      ? 'Local fallback'
      : m.model || providerName(m.provider);
}
function button(text, symbol, action, cls = '') {
  const b = node('button', cls);
  b.type = 'button';
  if (symbol) b.append(icon(symbol));
  b.append(node('span', '', text));
  b.onclick = action;
  return b;
}
let timer;
function notify(message) {
  clearTimeout(timer);
  $('toast').textContent = String(message);
  $('toast').hidden = false;
  timer = setTimeout(() => {
    $('toast').hidden = true;
  }, 4800);
}
function controls() {
  const m = model();
  $('prompt').disabled = state.loading || state.busy;
  $('send').disabled = !state.busy && (!m || state.loading || !$('prompt').value.trim());
  $('send').replaceChildren(icon(state.busy ? 'stop' : 'send'));
  $('send').title = state.busy ? 'Zatrzymaj (Esc)' : 'Wyślij (Enter)';
  $('send').setAttribute('aria-label', state.busy ? 'Zatrzymaj' : 'Wyślij');
  $('choose').disabled = !m || state.busy;
  $('reason').disabled = state.busy;
  $('reason').hidden = !m?.levels.length;
  $('modelName').textContent = m ? modelName(m) : 'Łączenie…';
  $('levelName').textContent = levels[state.level] || state.level || '';
  $('route').textContent = m
    ? m.provider === 'local-fallback'
      ? 'Brak modelu językowego'
      : 'Dostawca · ' + providerName(m.provider)
    : '';
}
function select(index) {
  state.model = index;
  state.level = model().effort;
  controls();
}
function title(id, record) {
  if (!id) return 'Nowa rozmowa';
  if (state.titles.has(id)) return state.titles.get(id);
  const rec = record || state.snapshot?.sessions.find((x) => x.id === id);
  if (id.startsWith('desktop-') && rec) {
    const t = new Date(rec.updated_at);
    if (!isNaN(t)) {
      return t.toLocaleString('pl-PL', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    }
  }
  return id;
}
function recent() {
  const list = $('recents');
  list.replaceChildren();
  if (!state.snapshot) return;
  for (const entry of state.snapshot.sessions) {
    const b = button(title(entry.id), 'chat', () => openSession(entry.id));
    b.title = title(entry.id) + '\n' + entry.id;
    b.classList.toggle('active', state.view === 'chat' && entry.id === state.session);
    list.append(b);
  }
  if (!list.childElementCount)
    list.append(
      node(
        'p',
        '',
        state.snapshot.database
          ? 'Tutaj pojawią się Twoje rozmowy.'
          : 'Nie udało się odczytać historii.',
      ),
    );
}
function stats(data) {
  $('build').textContent = 'Memphis ' + data.version + '  ·  Linux  ·  Tauri 2';
  $('metrics').replaceChildren();
  $('details').replaceChildren();
  for (const [label, value] of [
    ['Łańcuchy', data.chains],
    ['Bloki', data.blocks],
    ['Wpisy w indeksie', data.memory ? data.entries : '—'],
  ]) {
    const cell = node('div', 'metric');
    cell.append(node('strong', '', value.toLocaleString('pl-PL')), label);
    $('metrics').append(cell);
  }
  for (const [label, value] of [
    ['Silnik', 'memphis-operator'],
    ['Domyślny dostawca', providerName(data.provider)],
    ['Baza rozmów', data.database ? 'Dostępna' : 'Niedostępna'],
    ['Indeks pamięci', data.memory ? 'Dostępny' : 'Niedostępny'],
    ['Tryb indeksowania', data.mode],
  ]) {
    const row = node('div', 'row', label);
    row.append(node('strong', '', value));
    $('details').append(row);
  }
}
let refreshId = 0;
async function refresh() {
  const generation = ++refreshId;
  $('refresh').disabled = true;
  try {
    const data = await invoke('overview');
    if (generation !== refreshId) return;
    state.snapshot = data;
    if (!state.models.length) {
      state.models = data.models;
      select(0);
    }
    $('status').classList.toggle('ok', data.database);
    $('status').textContent = data.database ? 'Silnik aktywny' : 'Brak bazy';
    $('foot').textContent = 'v' + data.version + '  ·  Lokalnie';
    recent();
    stats(data);
  } catch (error) {
    if (generation !== refreshId) return;
    $('status').className = '';
    $('status').textContent = 'Błąd silnika';
    $('foot').textContent = 'Odśwież połączenie';
    notify(error);
  } finally {
    if (generation === refreshId) $('refresh').disabled = false;
  }
}
function jump() {
  $('scroll').scrollTop = $('scroll').scrollHeight;
  $('down').hidden = true;
}
function nearEnd() {
  const el = $('scroll');
  return el.scrollHeight - el.scrollTop - el.clientHeight < 95;
}
function renderText(el, text) {
  el.replaceChildren();
  // Output is untrusted. No HTML, URLs, embedded resources or event attributes.
  text.split(/^\x60\x60\x60[^\n]*\n?/gm).forEach((part, index) => {
    if (!part) return;
    if (index % 2) {
      el.append(node('pre', '', part.trimEnd()));
      return;
    }
    for (const run of part.split(/(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60)/g)) {
      if (run.startsWith('**') && run.endsWith('**') && run.length > 4)
        el.append(node('strong', '', run.slice(2, -2)));
      else if (run.startsWith('\x60') && run.endsWith('\x60') && run.length > 2)
        el.append(node('code', '', run.slice(1, -1)));
      else el.append(run);
    }
  });
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = node('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) {
      notify('Zaznacz tekst i użyj Ctrl+C.');
      return;
    }
  }
  notify('Skopiowano odpowiedź.');
}
function message(role, text, modelId, target = $('thread')) {
  $('welcome').hidden = true;
  const block = node('div', 'message ' + role);
  target.append(block);
  if (role === 'user') {
    block.textContent = text;
    return;
  }
  const head = node('div', 'who');
  const logo = node('img');
  logo.src = 'mark.svg';
  logo.alt = '';
  const meta = node('small', '', modelId || '');
  head.append(logo, 'Memphis', meta);
  const body = node('div', 'reply');
  block.append(head, body);
  const finish = (answer, extra) => {
    renderText(body, answer);
    meta.textContent = extra || '';
    if (answer) {
      const options = node('div', 'reply-actions');
      options.append(
        button('Kopiuj', 'copy', () => copy(answer), 'copy'),
        button('Utwórz umiejętność', 'plus', () => skillLab(null, answer), 'copy'),
      );
      block.append(options);
    }
  };
  if (text) finish(text, modelId);
  return { body, finish, block };
}
function busy() {
  if (!state.busy) return false;
  show('chat');
  notify('Zatrzymaj odpowiedź lub poczekaj na jej zakończenie.');
  return true;
}
function resize() {
  const field = $('prompt');
  field.style.height = 'auto';
  field.style.height = Math.max(56, field.scrollHeight) + 'px';
}
const drafts = new Map();
let before = null;
const older = $('older');
older.onclick = async () => {
  if (!before || state.loading || older.disabled) return;
  const gen = state.read;
  older.disabled = true;
  try {
    const page = await invoke('history', { session: state.session, before });
    if (gen !== state.read) return;
    const thread = $('thread');
    const anchor = thread.firstElementChild;
    const top = anchor?.getBoundingClientRect().top;
    const fragment = document.createDocumentFragment();
    for (const entry of page.rows) message(entry.role, entry.text, entry.model, fragment);
    thread.prepend(fragment);
    before = page.next;
    older.hidden = !before;
    if (anchor) $('scroll').scrollTop += anchor.getBoundingClientRect().top - top;
  } catch (error) {
    if (gen === state.read) notify(error);
  } finally {
    if (gen === state.read) older.disabled = false;
  }
};
async function openSession(id = null) {
  if (busy()) return;
  $('modal').close();
  const gen = ++state.read;
  mission.remember();
  state.loading = true;
  controls();
  try {
    await mission.ready;
    const { rows, next } = id
      ? await invoke('history', { session: id, before: null })
      : { rows: [], next: null };
    if (gen !== state.read) return;
    before = next;
    older.hidden = !before;
    older.disabled = false;
    state.session = id;
    const first = rows.find((row) => row.role === 'user');
    if (first && id.startsWith('desktop-') && !state.titles.has(id)) {
      state.titles.set(id, first.text.split('\n')[0].slice(0, 66));
    }
    $('thread').replaceChildren();
    $('welcome').hidden = !!id;
    if (id && !rows.length)
      $('thread').append(node('p', 'info', 'Ta sesja nie zawiera wiadomości czatu operatora.'));
    for (const entry of rows) message(entry.role, entry.text, entry.model);
    $('prompt').value = drafts.get(id) || '';
    show('chat');
    resize();
    jump();
  } catch (error) {
    if (gen === state.read) notify(error);
  } finally {
    if (gen === state.read) {
      older.disabled = false;
      state.loading = false;
      controls();
      $('prompt').focus();
    }
  }
}
async function cancel() {
  if (!state.busy) return;
  $('progress').textContent = 'Zatrzymywanie odpowiedzi…';
  try {
    await invoke('stop');
  } catch (error) {
    notify(error);
  }
}
async function send(event) {
  event.preventDefault();
  if (state.busy) {
    await cancel();
    return;
  }
  const text = $('prompt').value.trim(),
    m = model();
  if (!m || !text || state.loading) return;
  state.busy = true;
  const original = state.session;
  if (!state.session) {
    state.session =
      'desktop-' +
      Array.from(crypto.getRandomValues(new Uint32Array(4)), (x) =>
        x.toString(16).padStart(8, '0'),
      ).join('');
    state.titles.set(state.session, text.split('\n')[0].slice(0, 66));
  }
  const session = state.session;
  const turn = { session, prompt: text, provider: m.provider, model: m.model, effort: state.level };
  $('heading').textContent = title(session);
  mission.current();
  $('prompt').value = '';
  resize();
  controls();
  message('user', text);
  const reply = message('assistant', '', modelName(m));
  let streamed = '',
    done = false;
  $('progress').hidden = false;
  $('progress').textContent = 'Memphis przygotowuje odpowiedź…';
  jump();
  const updates = new Channel();
  updates.onmessage = (event) => {
    if (done) return;
    if (event.tool) {
      $('progress').textContent = 'Narzędzie · ' + event.tool;
      return;
    }
    if (event.text) {
      const stick = nearEnd();
      streamed += event.text;
      reply.body.append(event.text);
      $('progress').textContent = 'Generowanie odpowiedzi…';
      if (stick) jump();
    }
  };
  try {
    const result = await invoke('chat', { turn, updates });
    if (!original && drafts.has(null)) mission.note(null, '');
    mission.note(session, '');
    done = true;
    const stick = nearEnd();
    const meta = [
      result.model,
      result.tokens != null ? (result.usage?.estimated ? '≈ ' : '') + result.tokens + ' tok.' : '',
      result.degraded ? 'tryb awaryjny' : '',
    ]
      .filter(Boolean)
      .join('  ·  ');
    reply.finish(result.text || streamed, meta);
    if (result.usage || result.estimate)
      reply.block.append(button('Kontekst', 'layers', () => showUsage(result), 'copy'));
    if (stick) jump();
    void refresh();
  } catch (error) {
    done = true;
    reply.block.previousElementSibling?.remove();
    reply.block.remove();
    if (!$('thread').childElementCount) $('welcome').hidden = false;
    if (!original) {
      state.titles.delete(session);
      state.session = null;
      $('heading').textContent = title(null);
      mission.current();
    }
    $('prompt').value = text;
    mission.note(original, text);
    resize();
    notify(error);
  } finally {
    state.busy = false;
    controls();
    $('progress').hidden = true;
    if (state.view === 'chat') $('prompt').focus();
  }
}

function dialog(title) {
  const modal = $('modal');
  $('modalHeading').textContent = title;
  $('options').replaceChildren();
  if (!modal.open) modal.showModal();
  return $('options');
}
function chooseModel() {
  const box = dialog('Model rozmowy');
  for (const [index, m] of state.models.entries()) {
    const current = index === state.model;
    const b = button(
      modelName(m),
      current ? 'check' : 'box',
      () => {
        select(index);
        $('modal').close();
      },
      current ? 'chosen' : '',
    );
    b.append(node('small', '', providerName(m.provider)));
    box.append(b);
  }
  const more = button(
    'Sprawdź dostępne modele',
    'refresh',
    async () => {
      more.disabled = true;
      more.querySelector('span').textContent = 'Sprawdzam dostawców…';
      try {
        const current = model(),
          level = state.level;
        const list = await invoke('models');
        const index = list.findIndex(
          (m) => m.provider === current.provider && m.model === current.model,
        );
        state.models = list;
        select(Math.max(0, index));
        if (index !== -1) state.level = level;
        controls();
        if ($('modal').open && more.isConnected) chooseModel();
      } catch (error) {
        $('modal').close();
        notify(error);
      }
    },
    'discover',
  );
  box.append(
    more,
    node(
      'p',
      'info',
      'Pobiera listy modeli od skonfigurowanych dostawców. Nie wysyła treści rozmowy.',
    ),
  );
}
function reasoning() {
  const box = dialog('Poziom rozumowania');
  for (const l of model().levels) {
    const b = button(
      levels[l] || l,
      l === state.level ? 'check' : 'reason',
      () => {
        state.level = l;
        controls();
        $('modal').close();
      },
      l === state.level ? 'chosen' : '',
    );
    b.append(node('small', '', l));
    box.append(b);
  }
  box.append(node('p', 'info', 'Ustawienie dotyczy kolejnych wiadomości w tym oknie.'));
}
function findSession() {
  if (busy()) return;
  const box = dialog('Wszystkie rozmowy'),
    q = node('input'),
    list = node('div', 'session-options'),
    note = node('p', 'info');
  note.setAttribute('role', 'status');
  q.type = 'search';
  q.placeholder = 'Identyfikator lub tytuł z tego okna…';
  q.setAttribute('aria-label', 'Szukaj rozmowy');
  const more = button('Pokaż kolejne rozmowy', 'down', () => load(next), 'discover');
  more.hidden = true;
  box.append(q, list, note, more);
  let next = null,
    generation = 0,
    timer;
  const seen = new Set();
  async function load(after) {
    if (!q.isConnected || !$('modal').open) return;
    const gen = ++generation;
    const query = q.value.trim().toLocaleLowerCase('pl');
    const aliases = query
      ? [...state.titles]
          .filter(([, label]) => label.toLocaleLowerCase('pl').includes(query))
          .map(([id]) => id)
      : [];
    more.disabled = true;
    note.textContent = 'Wczytywanie…';
    try {
      const page = await invoke('sessions', { query, aliases, after });
      if (gen !== generation || !q.isConnected) return;
      next = page.next;
      for (const item of page.rows) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const label = title(item.id, item);
        const b = button(
          label,
          'chat',
          () => openSession(item.id),
          item.id === state.session ? 'chosen' : '',
        );
        b.title = item.id;
        if (label !== item.id) b.querySelector('span').append(node('code', '', item.id));
        if (drafts.has(item.id) || (state.session === item.id && $('prompt').value))
          b.append(node('small', '', 'Szkic'));
        list.append(b);
      }
      more.hidden = !next;
      note.textContent = seen.size ? 'Wyświetlono · ' + seen.size : 'Brak pasujących rozmów.';
    } catch (error) {
      if (gen === generation) note.textContent = String(error);
    } finally {
      if (gen === generation) more.disabled = false;
    }
  }
  q.oninput = () => {
    generation++;
    list.replaceChildren();
    seen.clear();
    more.hidden = true;
    note.textContent = 'Wyszukiwanie…';
    clearTimeout(timer);
    timer = setTimeout(() => load(null), 150);
  };
  q.onkeydown = (e) => {
    if (e.key === 'Enter') list.querySelector('button')?.click();
  };
  void load(null);
  q.focus();
}
$('composer').onsubmit = send;
$('prompt').oninput = () => {
  mission.remember();
  resize();
  controls();
};
$('prompt').onkeydown = (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('composer').requestSubmit();
  }
};
$('scroll').onscroll = () => {
  $('down').hidden = nearEnd();
};
$('down').onclick = jump;
$('engine').onclick = () => show('engine');
$('panel').onclick = () => document.body.classList.toggle('fold');
$('new').onclick = () => openSession();
$('find').onclick = findSession;
$('home').onclick = () => show('chat');

$('memory').onclick = $('recall').onclick = () => show('memory');
$('close').onclick = () => $('modal').close();
$('choose').onclick = chooseModel;
$('reason').onclick = reasoning;
$('modal').onclose = () => {
  if (state.view === 'chat') $('prompt').focus();
};
for (const b of document.querySelectorAll('.back')) b.onclick = () => show('chat');
for (const b of document.querySelectorAll('[data-prompt]'))
  b.onclick = () => {
    const text = $('prompt');
    text.value = b.dataset.prompt + text.value;
    mission.remember();
    text.focus();
    resize();
    controls();
  };
document.addEventListener('keydown', (e) => {
  if ($('modal').open) return;
  if (e.ctrlKey && !e.altKey && !e.shiftKey) {
    const target = { n: 'new', k: 'find', m: 'memory', b: 'panel', '/': 'help' }[
      e.key.toLowerCase()
    ];
    if (target) {
      e.preventDefault();
      $(target).click();
    }
  }
  if (e.key === 'Escape') {
    if (state.view !== 'chat') show('chat');
    else void cancel();
  }
});
void window.__TAURI__.event.listen('turn-active', () => {
  show('chat');
  notify('Zatrzymaj odpowiedź przed zamknięciem okna.');
});
controls();
void refresh();
