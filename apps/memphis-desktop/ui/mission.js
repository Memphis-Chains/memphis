/* global $, button, dialog, invoke, node, notify, recent, state, title, Channel, busy, cancel, controls, drafts, levels, model, modelName, openSession, providerName, refresh, resize, select, icon */
/* exported mission */
'use strict';

// This cache only holds desktop metadata. The engine owns transcripts, reviews
// and actual tool execution. Never use HTML from a task, a model or a draft.
const mission = (() => {
  let board,
    revision,
    projectId,
    view,
    tabs,
    content,
    summary,
    gen = 0;
  let section = 'tasks',
    running = null,
    events = 0,
    initError = false,
    saving = false;
  const versions = new Map(),
    dirty = new Map();
  let saveTimer,
    pending = Promise.resolve();
  const statusLabels = {
    queued: 'W kolejce',
    running: 'Wysłano do silnika',
    review: 'Do odbioru',
    done: 'Przyjęte',
    cancelled: 'Zamknięte',
    check: 'Sprawdź przebieg',
  };
  let openArtifact;
  const name = (t) =>
    modelName(t) +
    (t.model ? ' · ' + providerName(t.provider) : '') +
    (t.effort ? ' · ' + (levels[t.effort] || t.effort) : '');
  const active = () => board?.projects.find((p) => p.id === projectId);
  const items = () => board.tasks.filter((t) => t.project === projectId);
  const empty = (parent, text) => parent.append(node('p', 'mc-empty', text));
  const error = (message) => notify(String(message));
  const choice = (value, label) => {
    const o = node('option', '', label);
    o.value = value;
    return o;
  };
  const action = (parent, text, symbol, fn, cls = '') => {
    const b = button(text, symbol, fn, cls);
    parent.append(b);
    return b;
  };
  function field(parent, label, input) {
    const row = node('label', 'mc-field', label);
    row.append(input);
    parent.append(row);
    return input;
  }
  function apply(data) {
    revision = data.revision;
    board = data.board;
    if (!active()) projectId = board.projects[0]?.id;
  }
  function showSave(text, warn = false) {
    $('draft-state').textContent = text;
    $('draft-state').classList.toggle('mc-warning', warn);
  }
  async function restore() {
    try {
      const data = await invoke('desk');
      apply(data);
      for (const row of data.notes) {
        const id = row.session || null;
        versions.set(id, row.revision);
        if (row.title) state.titles.set(id, row.title);
        if (row.draft && !dirty.has(id)) drafts.set(id, row.draft);
      }
      if (!$('prompt').value && drafts.has(state.session) && !state.busy) {
        $('prompt').value = drafts.get(state.session);
        resize();
        controls();
        showSave('Przywrócono szkic');
      }
      recent();
    } catch (e) {
      initError = true;
      showSave('Zapis szkiców niedostępny', true);
      error(e);
    }
  }
  const ready = restore();

  // Coalesce keystrokes, but preserve writes issued while another is awaiting IPC.
  function flush() {
    clearTimeout(saveTimer);
    pending = pending
      .catch(() => {})
      .then(async () => {
        await ready;
        if (initError && dirty.size) throw Error('Brak dostępu do zapisanych szkiców.');
        for (const [id, value] of [...dirty]) {
          const v = await invoke('desk_note', {
            session: id || '',
            revision: versions.get(id) || 0,
            ...value,
          });
          versions.set(id, v);
          if (dirty.get(id) === value) dirty.delete(id);
        }
        if (!dirty.size && !initError) showSave(drafts.has(state.session) ? 'Szkic lokalny' : '');
      });
    pending.catch((e) => {
      showSave('Nie zapisano szkicu', true);
      error(e);
    });
    return pending;
  }
  function note(id, draft) {
    if (draft) drafts.set(id, draft);
    else drafts.delete(id);
    const title = (state.titles.get(id) || '').replace(/\p{Cc}/gu, ' ').trim();
    dirty.set(id, { title, draft });
    clearTimeout(saveTimer);
    showSave('Zapisywanie…');
    saveTimer = setTimeout(flush, 320);
  }
  function remember() {
    if (!state.busy && !state.loading && $('prompt').value !== (drafts.get(state.session) || ''))
      note(state.session, $('prompt').value);
  }
  function updateTitle() {
    const id = state.session;
    if (!id || busy()) return;
    const box = dialog('Tytuł rozmowy');
    const text = field(box, 'Nazwa widoczna tylko w tym profilu', node('input'));
    text.value = title(id);
    text.maxLength = 120;
    action(
      box,
      'Zapisz tytuł',
      'check',
      async () => {
        if (!text.value.trim()) return;
        state.titles.set(id, text.value.trim());
        note(id, $('prompt').value);
        try {
          await flush();
          $('heading').textContent = title(id);
          recent();
          $('modal').close();
        } catch (e) {
          error(e);
        }
      },
      'primary',
    );
    action(box, 'Przypnij rozmowę do projektu', 'plan', () => attach('chat', id));
    text.select();
  }
  function current() {
    $('title-edit').hidden = !state.session || state.view !== 'chat';
    if (!dirty.size && !initError) showSave(drafts.has(state.session) ? 'Szkic lokalny' : '');
  }
  function confirm(title, lines, label, fn) {
    const box = dialog(title);
    for (const text of lines) box.append(node('p', 'mc-detail', text));
    const yes = action(
      box,
      label,
      'check',
      async () => {
        yes.disabled = true;
        try {
          await fn();
          if (yes.isConnected) $('modal').close();
        } catch (e) {
          yes.disabled = false;
          error(e);
        }
      },
      'primary',
    );
    action(box, 'Wróć', null, () => $('modal').close());
  }
  async function edit(change) {
    if (saving || state.busy) throw Error('Poczekaj na zakończenie pracy silnika.');
    saving = true;
    try {
      apply(await invoke('desk_edit', { revision, change }));
      if (change.kind === 'project') projectId = board.projects.at(-1).id;
      if (['project', 'task'].includes(change.kind)) section = 'tasks';
      if (state.view === 'mission') render();
    } finally {
      saving = false;
    }
  }
  function form(title, label, fn) {
    const box = dialog(title);
    const f = node('form', 'mc-form');
    box.append(f);
    const submit = action(box, label, 'check', () => f.requestSubmit(), 'primary');
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        await fn();
        if (submit.isConnected) $('modal').close();
      } catch (e) {
        error(e);
        submit.disabled = false;
      }
    };
    f.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key === 'Enter') {
        e.preventDefault();
        f.requestSubmit();
      }
    });
    submit.title = 'Ctrl+Enter';
    return f;
  }
  function createProject() {
    const f = form('Nowy projekt', 'Utwórz projekt', () =>
      edit({
        kind: 'project',
        name: title.value,
        goal: goal.value,
        budget: budget.value ? Number(budget.value) : null,
      }),
    );
    const title = field(f, 'Nazwa', node('input'));
    title.id = 'project-name';
    title.maxLength = 80;
    title.required = true;
    const goal = field(f, 'Co ma powstać?', node('textarea'));
    goal.maxLength = 500;
    const budget = field(f, 'Plan tokenów · opcjonalny, bez automatycznej blokady', node('input'));
    budget.type = 'number';
    budget.min = '1';
    budget.max = '1000000000';
    title.focus();
  }
  function createTask() {
    const p = active();
    const f = form('Zadanie · ' + p.name, 'Dodaj do kolejki', () => {
      const m = state.models[Number(agent.value)];
      if (!m) throw Error('Wybierz model dostępny w silniku.');
      return edit({
        kind: 'task',
        project: p.id,
        prompt: prompt.value.trim(),
        provider: m.provider,
        model: m.model ?? null,
        effort: effort.value || null,
        priority: priority.checked,
        after: after.value || null,
      });
    });
    const prompt = field(f, 'Polecenie dla modelu', node('textarea'));
    prompt.id = 'task-text';
    prompt.maxLength = 8000;
    prompt.required = true;
    const agent = field(f, 'Wykonawca', node('select'));
    const effort = field(f, 'Poziom rozumowania', node('select'));
    function fill() {
      const m = state.models[Number(agent.value)];
      effort.replaceChildren(...(m?.levels || []).map((l) => choice(l, levels[l] || l)));
      effort.parentElement.hidden = !effort.options.length;
      effort.value = m === model() ? state.level || '' : m?.effort || '';
    }
    function fillModels() {
      agent.replaceChildren(
        ...state.models.map((m, i) =>
          choice(i, modelName(m) + (m.model ? ' · ' + providerName(m.provider) : '')),
        ),
      );
      agent.value = String(state.model);
      fill();
    }
    agent.onchange = fill;
    fillModels();
    const discover = action(f, 'Sprawdź dostępne modele', 'refresh', async () => {
      discover.disabled = true;
      try {
        const list = await invoke('models');
        if (!list.length) throw Error('Brak modeli.');
        const old = model(),
          index = list.findIndex((m) => m.provider === old?.provider && m.model === old?.model);
        state.models = list;
        if (index < 0) select(0);
        else state.model = index;
        fillModels();
      } catch (e) {
        error(e);
      } finally {
        discover.disabled = false;
      }
    });
    const after = field(f, 'Po przyjęciu wyniku', node('select'));
    after.append(choice('', 'Bez zależności'));
    for (const t of items().filter((t) => t.status !== 'cancelled'))
      after.append(choice(t.id, t.prompt.slice(0, 64) + ' · ' + t.id.slice(0, 8)));
    const priority = field(f, 'Wysoki priorytet', node('input'));
    priority.type = 'checkbox';
    f.append(node('small', '', 'Zapis lokalny. Przed wysłaniem zobaczysz treść i dostawcę.'));
    prompt.focus();
  }
  async function preview(t) {
    if (state.busy || saving) return;
    if (!state.models.some((m) => m.provider === t.provider && (m.model ?? null) === t.model)) {
      throw Error('Najpierw odśwież dostępne modele w menu rozmowy.');
    }
    const seen = revision;
    const permissions = await invoke('permissions');
    const lines = [
      name(t) + ' · Tier ' + permissions.tier,
      t.provider === 'local-fallback'
        ? 'Lokalna odpowiedź diagnostyczna, bez modelu językowego.'
        : t.provider === 'ollama'
          ? 'Polecenie zostanie przekazane skonfigurowanemu serwerowi Ollama.'
          : 'Wyślesz polecenie do dostawcy ' + providerName(t.provider) + '.',
      t.prompt,
      'Silnik użyje osobnej rozmowy i zwykłych uprawnień narzędzi. Cel projektu, przypięte źródła i poprzednie zadania nie są automatycznie dołączane.',
    ];
    confirm('Uruchomić zadanie?', lines, 'Uruchom w Memphis', async () => {
      if (state.busy || seen !== revision) throw Error('Odśwież zadanie.');
      if ((await invoke('permissions')).tier !== permissions.tier)
        throw Error('Poziom zmienił się. Sprawdź ponownie.');
      $('modal').close();
      await run(t, seen, permissions.tier);
    });
  }
  async function run(t, seen, tier) {
    running = t.id;
    state.busy = true;
    events = 0;
    controls();
    $('progress').hidden = false;
    const progress = (text) => {
      $('progress').textContent = text;
      if ($('mc-progress')) $('mc-progress').textContent = text;
    };
    render();
    progress('Czekam na silnik…');
    const updates = new Channel();
    updates.onmessage = (e) => {
      if (running !== t.id) return;
      if (e.tool) progress('Narzędzie · ' + e.tool);
      else if (e.text) {
        events += e.text.length;
        progress('Odebrano znaków · ' + events);
      }
    };
    try {
      await invoke('desk_run', { revision: seen, id: t.id, tier, updates });
      notify('Zakończono turę. Sprawdź wynik zadania.');
    } catch (e) {
      error(e);
    } finally {
      running = null;
      state.busy = false;
      controls();
      $('progress').hidden = true;
      void refresh();
      await load();
    }
  }
  function resolve(t, accept) {
    const label = accept ? 'Przyjmij wynik' : 'Zamknij bez akceptacji';
    confirm(
      label + '?',
      [
        t.prompt,
        accept
          ? 'Zadania zależne będzie można uruchomić osobno.'
          : 'Zmiana dotyczy tylko listy zadań. Nie cofa wykonanych operacji i nie ponawia polecenia.',
      ],
      label,
      () => edit({ kind: 'resolve', id: t.id, accept }),
    );
  }
  function card(t) {
    const row = node('article', 'mc-card');
    const head = node('div', 'mc-row');
    const status = running === t.id ? 'running' : t.status;
    head.append(
      node('span', 'mc-tag ' + status, running === t.id ? 'W toku' : statusLabels[status]),
      node('small', '', t.id.slice(0, 8)),
    );
    if (t.priority) head.append(node('small', 'mc-priority', 'Priorytet'));
    const text = node('strong', 'mc-prompt', t.prompt);
    row.append(head, text, node('small', '', name(t)));
    if (t.actual)
      row.append(
        node(
          'small',
          '',
          'Wynik · ' +
            t.actual +
            ' · ' +
            (t.tokens == null ? 'brak pomiaru' : (t.estimated ? '≈ ' : '') + t.tokens + ' tok.'),
        ),
      );
    const dep = t.after && board.tasks.find((d) => d.id === t.after);
    if (dep)
      row.append(
        node('small', '', 'Po · ' + dep.id.slice(0, 8) + ' · ' + statusLabels[dep.status]),
      );
    const actions = node('div', 'mc-row');
    row.append(actions);
    if (running === t.id) {
      row.append(node('small', '', 'Praca silnika…'));
      row.lastChild.id = 'mc-progress';
      action(actions, 'Zatrzymaj', 'stop', cancel);
    } else {
      action(actions, 'Treść', null, () =>
        dialog('Polecenie').append(node('p', 'mc-detail', t.prompt)),
      );
      if (status === 'queued') {
        action(actions, 'Uruchom', 'right', () => preview(t).catch(error), 'mc-go').disabled =
          state.busy || (!!dep && dep.status !== 'done');
      } else if (status !== 'cancelled') {
        action(actions, 'Rozmowa', 'chat', () => openSession(t.session)).disabled = state.busy;
      }
      if (status === 'review')
        action(actions, 'Przyjmij', 'check', () => resolve(t, true), 'mc-go').disabled = state.busy;
      if (status === 'check' || status === 'running')
        action(actions, 'Sprawdź', 'activity', () => show('recovery'));
      if (!['done', 'cancelled'].includes(status))
        action(actions, 'Zamknij', null, () => resolve(t, false)).disabled = state.busy;
    }
    return row;
  }
  function render() {
    if (!board || !content) return;
    const project = active();
    const list = items().sort((a, b) => Number(b.priority) - Number(a.priority));
    const picker = $('mc-project');
    picker.replaceChildren(...board.projects.map((p) => choice(p.id, p.name)));
    if (!project) picker.append(choice('', 'Brak projektów'));
    picker.disabled = !project;
    $('mc-new-project').hidden = !project && section !== 'drafts';
    $('mc-new-task').hidden = !project;
    picker.hidden = !project;
    picker.value = projectId || '';
    $('mc-new-task').disabled = !project || state.busy;
    $('mc-new-project').disabled = state.busy;
    $('mc-goal').textContent = project?.goal || '';
    const measured = list.filter((t) => t.tokens != null && !t.estimated);
    const used = measured.reduce((n, t) => n + t.tokens, 0);
    $('mc-budget').textContent = project
      ? 'Zmierzono · ' +
        (measured.length ? used + ' tok.' : 'brak pomiaru') +
        (project.budget ? ' / plan ' + project.budget : '') +
        (measured.length < list.filter((t) => ['done', 'review'].includes(t.status)).length
          ? ' · dane częściowe'
          : '')
      : '';
    tabs.replaceChildren();
    content.replaceChildren();
    for (const [key, label] of Object.entries({
      tasks: 'Tablica',
      agents: 'Wykonawcy',
      results: 'Wyniki',
      sources: 'Źródła',
      timeline: 'Historia',
      drafts: 'Szkice profilu',
    })) {
      const b = action(
        tabs,
        label,
        null,
        () => {
          section = key;
          render();
        },
        section === key ? 'mc-selected' : '',
      );
      b.setAttribute('aria-pressed', String(section === key));
      b.dataset.section = key;
    }
    if (section === 'drafts') {
      for (const [key, text] of drafts) {
        if (!text) continue;
        const b = action(
          content,
          title(key) + ' · ' + text.length + ' znaków',
          'chat',
          () => openSession(key),
          'mc-link',
        );
        b.disabled = state.busy;
      }
      if (!content.childElementCount) empty(content, 'Nie ma niewysłanych szkiców w tym profilu.');
    } else if (!project) {
      empty(
        content,
        'Utwórz pierwszy projekt i przypisz zadanie do modelu. Nic nie zostanie wysłane bez Twojego potwierdzenia.',
      );
      action(content, 'Utwórz projekt', 'plus', createProject, 'primary');
    } else if (section === 'tasks') {
      const columns = node('div', 'mc-columns');
      content.append(columns);
      for (const [key, label, states] of [
        ['todo', 'Kolejka', ['queued']],
        ['active', 'Praca i odbiór', ['running', 'review', 'check']],
        ['done', 'Zakończone', ['done', 'cancelled']],
      ]) {
        const col = node('section', 'mc-col ' + key);
        const entries = list.filter((t) =>
          states.includes(running === t.id ? 'running' : t.status),
        );
        col.append(node('h3', '', label + ' · ' + entries.length));
        if (!entries.length) empty(col, 'Brak zadań');
        for (const t of entries) col.append(card(t));
        columns.append(col);
      }
    } else if (section === 'agents') {
      const members = new Map();
      for (const t of list) {
        const k = name(t);
        if (!members.has(k)) members.set(k, []);
        members.get(k).push(t);
      }
      for (const [key, group] of members) {
        const row = node('article', 'mc-card');
        row.append(node('strong', '', key));
        for (const t of group)
          row.append(
            node(
              'small',
              '',
              statusLabels[t.id === running ? 'running' : t.status] + ' · ' + t.prompt.slice(0, 78),
            ),
          );
        content.append(row);
      }
      if (!members.size) empty(content, 'Dodaj zadanie, aby przypisać wykonawcę.');
    } else if (section === 'results') {
      for (const s of board.sources.filter(
        (s) => s.project === projectId && ['chat', 'file'].includes(s.category),
      )) {
        const row = node('article', 'mc-card');
        const chat = s.category === 'chat';
        row.append(
          node('small', '', chat ? 'Przypięta rozmowa' : 'Plik lokalny · Tier 2'),
          node('strong', '', chat ? title(s.reference) : s.reference),
        );
        const actions = node('div', 'mc-row');
        action(actions, 'Otwórz', chat ? 'chat' : 'folder', () =>
          chat ? openSession(s.reference) : openArtifact(s.reference).catch(error),
        );
        action(actions, 'Odepnij', null, () =>
          edit({ kind: 'pin', ...s, remove: true }).catch(error),
        );
        row.append(actions);
        content.append(row);
      }
      for (const t of list.filter((t) => ['review', 'done', 'check'].includes(t.status)))
        content.append(card(t));
      if (!content.childElementCount)
        empty(content, 'Tu znajdziesz wyniki zadań oraz przypięte pliki i rozmowy.');
      action(content, 'Pliki i media', 'folder', () => show('files'));
    } else if (section === 'sources') {
      for (const s of board.sources.filter(
        (s) => s.project === projectId && (!s.category || s.category === 'memory'),
      )) {
        const row = node('article', 'mc-card');
        row.append(node('strong', '', s.reference));
        action(row, 'Odepnij', null, () =>
          edit({ kind: 'pin', project: projectId, reference: s.reference, remove: true }).catch(
            error,
          ),
        );
        content.append(row);
      }
      if (!content.childElementCount)
        empty(
          content,
          'Przypnij odnośnik z wyników wyszukiwania pamięci. Treść pozostaje w indeksie Memphis.',
        );
      action(content, 'Przeszukaj pamięć', 'search', () => show('memory'));
    } else {
      for (const e of board.timeline.filter((e) => e.project === projectId)) {
        const row = node('div', 'mc-row mc-event');
        row.append(
          node('small', '', new Date(e.at).toLocaleString('pl-PL')),
          node('span', '', e.text),
        );
        content.append(row);
      }
      if (!content.childElementCount)
        empty(content, 'Brak zdarzeń projektu w ostatnich 250 wpisach.');
    }
  }
  async function load() {
    const n = ++gen;
    await ready;
    const take = (key) => invoke(key).catch(() => null);
    const [data, ops, recovery, perms, requests] = await Promise.all(
      ['desk', 'operations', 'recovery', 'permissions', 'requests'].map(take),
    );
    if (n !== gen) return;
    if (data && !saving) apply(data);
    if (!data || !board) {
      summary.replaceChildren();
      $('mc-fresh').textContent = 'Odczyt nie powiódł się';
      $('mc-goal').textContent = $('mc-budget').textContent = '';
      $('mc-project').disabled = true;
      content.replaceChildren();
      tabs.replaceChildren();
      $('mc-new-project').disabled = $('mc-new-task').disabled = true;
      empty(
        content,
        'Nie można otworzyć obszaru pracy. Sprawdź dostęp do danych aplikacji i odśwież widok.',
      );
      return;
    }
    summary.replaceChildren();
    function metric(label, value, to) {
      const b = action(summary, label, null, () => show(to), 'mc-stat');
      b.append(node('strong', '', value ?? 'Brak danych'), icon('right'));
    }
    const backup = {
      healthy: 'Sprawdzona',
      degraded: 'Wymaga uwagi',
      failed: 'Błąd',
      'not-configured': 'Wyłączona',
      unknown: 'Brak wyniku',
    };
    metric('Kopia danych', backup[ops?.backup?.state], 'operations');
    metric('Tury do oceny', recovery?.review, 'recovery');
    metric('Propozycje zmian', Array.isArray(requests) ? requests.length : null, 'evolve');
    metric(
      'Uprawnienia',
      perms ? (perms.warning ? 'Sprawdź · ' : '') + 'Tier ' + perms.tier : null,
      'settings',
    );
    $('mc-fresh').textContent =
      'Odczyt lokalny · ' +
      new Date().toLocaleTimeString('pl-PL') +
      (ops?.schedule ? ' · aktywne harmonogramy ' + ops.schedule.enabled : '');
    render();
  }
  function attach(category, ref) {
    if (!board?.projects.length) {
      $('modal').close();
      show('mission');
      notify('Najpierw utwórz projekt.');
      return;
    }
    const box = dialog('Przypnij do projektu');
    box.append(
      node(
        'p',
        'mc-detail',
        ref + ' · zapisz tylko odnośnik, bez kopiowania treści i przesyłania jej do modelu.',
      ),
    );
    for (const p of board.projects)
      action(box, p.name, 'plan', async () => {
        try {
          await edit({ kind: 'pin', project: p.id, category, reference: ref, remove: false });
          projectId = p.id;
          section = category === 'memory' ? 'sources' : 'results';
          $('modal').close();
          show('mission');
        } catch (e) {
          error(e);
        }
      });
  }
  function pin(parent, hit) {
    const ref =
      hit.mode === 'semantic'
        ? hit.id && 'Indeks · ' + hit.id
        : hit.chain &&
          hit.index != null &&
          hit.chain + ' #' + hit.index + ' · ' + (hit.kind || 'wpis');
    if (!ref) return;
    action(parent, 'Przypnij źródło', 'layers', () => attach('memory', ref), 'mc-pin');
  }
  async function review(id) {
    try {
      const preview = await invoke('review_details', { id });
      const lines = [
        id,
        ...preview.operations.map(
          (op) =>
            op.tool +
            ' · ' +
            (op.status === 'started' ? 'rozpoczęto' : 'wynik nieznany') +
            ' · ' +
            op.operation,
        ),
        'Potwierdzenie obejmie tę turę i wszystkie wymienione wywołania. Nie cofa operacji ani nie potwierdza ich sukcesu.',
        'Ostateczną decyzję podejmiesz w lokalnym terminalu XFCE. Po zakończeniu odśwież listę.',
      ];
      confirm('Ocena przerwanej tury', lines, 'Przejdź do terminala', async () => {
        await invoke('review_terminal', { id, preview });
        notify('Przekazano prośbę do terminala. Odśwież po potwierdzeniu.');
      });
    } catch (e) {
      error(e);
    }
  }
  function mount(page, back, openFile) {
    openArtifact = openFile;
    document.addEventListener('keydown', (e) => {
      if (state.view !== 'mission' || $('modal').open || state.busy || !board || !e.ctrlKey) return;
      if (e.key === 'Enter' && !e.shiftKey && section === 'tasks' && active()) {
        e.preventDefault();
        const first = content.querySelector('.mc-col.todo .mc-go:not(:disabled)');
        if (first) first.click();
        else notify('Brak gotowego zadania w tym projekcie.');
        return;
      }
      if (!e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === 'p') {
        e.preventDefault();
        createProject();
      }
      if (key === 'n' && active()) {
        e.preventDefault();
        createTask();
      }
    });
    view = page('missionView', 'Mission Control');
    const fresh = node('p', '');
    fresh.id = 'mc-fresh';
    fresh.textContent = 'Sprawdzam stan lokalny…';
    summary = node('div', 'mc-summary');
    const row = node('div', 'mc-row mc-projects');
    const picker = node('select');
    picker.id = 'mc-project';
    picker.setAttribute('aria-label', 'Projekt');
    picker.onchange = () => {
      projectId = picker.value;
      render();
    };
    row.append(picker);
    action(row, 'Nowy projekt', 'plus', createProject).id = 'mc-new-project';
    action(row, 'Dodaj zadanie', 'plus', createTask, 'primary').id = 'mc-new-task';
    const goal = node('p', '');
    goal.id = 'mc-goal';
    const budget = node('small', '');
    budget.id = 'mc-budget';
    tabs = node('div', 'mc-row mc-tabs');
    content = node('div', 'mc-content');
    view.append(fresh, summary, row, goal, budget, tabs, content, back());
    $('mc-new-project').disabled = $('mc-new-task').disabled = true;
    $('title-edit').onclick = updateTitle;
    $('mc-new-project').title = 'Ctrl+Shift+P';
    $('mc-new-task').title = 'Ctrl+Shift+N';
    $('mission-quick').onclick = () => show('mission');
    window.__TAURI__.event
      .listen('flush-before-close', async () => {
        if (state.busy || saving) {
          notify('Poczekaj na zakończenie pracy.');
          return;
        }
        remember();
        $('prompt').readOnly = true;
        try {
          await flush();
          await invoke('close_ready');
        } catch (e) {
          $('prompt').readOnly = false;
          confirm(
            'Nie można zapisać szkicu',
            [String(e), 'Zostań w oknie, żeby skopiować tekst lub ponowić próbę zapisu.'],
            'Zamknij bez zapisu',
            () => invoke('close_ready'),
          );
        }
      })
      .then(() => invoke('listen_close'))
      .catch(error);
  }
  return { attach, mount, load, remember, note, current, review, pin, ready };
})();
