/* global button, dialog, icon, invoke, node, state, areas, displayArea, mission, skillLab */
/* exported showUsage, createWorkspace, desktopViews, toolTitles */
'use strict';

// The catalog describes where a feature lives. Only tools returned by
// native_tool_catalog can open a form in this window.
const desktopViews = {
  mission: ['Mission Control', 'grid', 'Projekty, agenci, zadania, wyniki, historia i szkice'],
  chat: ['Rozmowa', 'chat', 'Sesje, modele i poziomy rozumowania'],
  memory: ['Pamięć', 'layers', 'Szukaj w indeksach i łańcuchach'],
  tools: ['Narzędzia', 'plan', 'Dziennik, decyzje, kod i działania'],
  files: ['Pliki i media', 'folder', 'Przeglądaj i odtwarzaj lokalne pliki'],
  operations: ['Stan i zadania', 'activity', 'Kopie, harmonogram, kanały i indeksy'],
  recovery: ['Odzyskiwanie rozmów', 'activity', 'Przerwane tury i nieznane wyniki narzędzi'],
  providers: ['Dostawcy', 'plug', 'Konfiguracja i dostępne modele'],
  vault: ['Vault', 'lock', 'Sprawdź metadane i spójność wpisów'],
  evolve: ['Propozycje zmian', 'code', 'Przejrzyj kolejkę zmian kodu'],
  terminal: ['Terminal', 'terminal', 'Uruchom polecenie na komputerze'],
  settings: ['Ustawienia', 'gear', 'Poziom uprawnień okna'],
  engine: ['Silnik Memphis', 'activity', 'Wersja, baza rozmów i statystyki'],
  agora: ['Agora', 'store', 'Miejsce na oferty i zamówienia'],
  worker: ['Agora Worker', 'box', 'Miejsce na obsługę zadań Agory'],
  center: ['Centrum funkcji', 'grid', 'Wszystkie interfejsy Memphis'],
};
const toolTitles = {
  journal: 'Dodaj wpis do dziennika',
  decide: 'Zapisz decyzję',
  recall: 'Przypomnij wpis',
  search: 'Przeszukaj pamięć',
  chain_query: 'Odczytaj łańcuch',
  chain_verify: 'Sprawdź łańcuch',
  soul_read: 'Odczytaj profil',
  soul_write: 'Zaproponuj wpis do profilu',
  health: 'Sprawdź silnik',
  case_append: 'Dodaj zdarzenie',
  case_query: 'Znajdź zdarzenia',
  classify: 'Klasyfikuj',
  brave_search: 'Szukaj w Brave',
  web_fetch: 'Pobierz stronę',
  git: 'Git',
  glob: 'Znajdź pliki',
  grep: 'Znajdź tekst w plikach',
  code_read: 'Odczytaj kod',
  fs_write: 'Zapisz plik',
  exec: 'Uruchom polecenie',
  test: 'Uruchom testy',
  vault_list: 'Lista wpisów w sejfie',
  self_modify: 'Zaproponuj zmianę kodu',
  cron_script: 'Skrypty cykliczne',
};
const commandHints = {
  apps: 'Aplikacje i integracje',
  skills: 'Umiejętności',
  skill: 'Umiejętności',
  recovery: 'Odzyskiwanie przerwanych rozmów',
  backup: 'Kopie i przywracanie danych',
  providers: 'Diagnostyka dostawców',
  service: 'Usługa w tle',
  doctor: 'Diagnostyka instalacji',
  schedule: 'Harmonogram zadań',
  worker: 'Kolejka zadań Memphis',
  budget: 'Budżet i koszty',
  soul: 'Profil i tożsamość',
  identity: 'Tożsamość',
  network: 'Sieć',
  connections: 'Połączenia',
  chain: 'Łańcuchy',
  embed: 'Indeks semantyczny',
  search: 'Wyszukiwanie',
  audit: 'Audyt',
  consent: 'Zgody',
  tier: 'Uprawnienia',
  trust: 'Zaufanie',
  config: 'Konfiguracja',
  agents: 'Agenci',
  knowledge: 'Wiedza',
  kartograf: 'Kartograf',
  context: 'Kontekst',
  voice: 'Głos',
  deploy: 'Wdrożenie',
};
function statRow(label, value) {
  const row = node('div', 'row', label);
  row.append(node('strong', '', value == null ? 'Brak danych' : String(value)));
  return row;
}
function showUsage(result) {
  const target = dialog('Kontekst odpowiedzi');
  const usage = result.usage;
  target.append(node('h3', '', usage?.estimated ? 'Szacunek silnika' : 'Pomiar dostawcy'));
  if (!usage) target.append(node('p', 'info', 'Dostawca nie przekazał liczby tokenów.'));
  else
    target.append(
      statRow('Wejście', usage.prompt_tokens),
      statRow('Odpowiedź', usage.completion_tokens),
      statRow('Łącznie', usage.total_tokens),
    );
  if (result.contextWindow) target.append(statRow('Limit kontekstu', result.contextWindow));
  if (result.estimate) {
    target.append(node('h3', '', 'Szacunkowy podział wejścia'));
    for (const [k, v] of Object.entries({
      system: 'Instrukcje systemowe',
      memory: 'Pamięć',
      history: 'Historia',
      request: 'Pytanie',
      schemas: 'Schematy narzędzi',
      tool_output: 'Wyniki narzędzi',
    }))
      target.append(statRow(v, result.estimate[k]));
    target.append(
      node(
        'p',
        'info',
        'Przybliżenie na podstawie długości tekstu ostatniego żądania. Nie służy do obliczania opłat.',
      ),
    );
  }
}

function createWorkspace(page, backButton, openTool) {
  const center = page('centerView', 'Centrum funkcji');
  const search = node('input');
  search.type = 'search';
  search.placeholder = 'Znajdź funkcję, narzędzie lub polecenie…';
  search.setAttribute('aria-label', 'Szukaj we wszystkich funkcjach');
  search.id = 'feature-search';
  const query = node('div', 'feature-search');
  query.append(icon('search'), search);
  const filters = node('div', 'feature-filters');
  const results = node('div', 'feature-results');
  const note = node('p', 'info');
  note.setAttribute('role', 'status');
  center.append(query, filters, note, results, backButton());
  let catalog = null,
    selected = 'views',
    native = new Map(),
    limit = 32;
  const tabs = { views: 'Widoki', tools: 'Narzędzia', cli: 'CLI', tui: 'TUI', all: 'Wszystkie' };
  const normalize = (s) =>
    s
      .toLocaleLowerCase('pl')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replaceAll('ł', 'l');
  function selectTab(key) {
    selected = key;
    limit = 32;
    render();
  }
  for (const [key, label] of Object.entries(tabs)) {
    const tab = button(label, null, () => selectTab(key));
    tab.dataset.tab = key;
    filters.append(tab);
  }
  function guide(title, where, lines) {
    const box = dialog(title);
    box.append(node('p', 'info', where));
    for (const line of lines) box.append(node('pre', 'command-syntax', line));
  }
  function reference(item) {
    if (item.type === 'cli')
      guide(
        item.title,
        item.payload.usage.length
          ? 'Składnia z pomocy terminala. Wybierz właściwe opcje i sprawdź skutki przed użyciem.'
          : 'Nazwa z rejestru CLI. Brak osobnego opisu składni w pomocy.',
        item.payload.usage.length ? item.payload.usage.map((s) => 'memphis ' + s) : [item.title],
      );
    if (item.type === 'tui')
      guide(
        'Konsola Memphis',
        item.payload.route === 'Unsupported'
          ? 'Funkcja oznaczona jako nieobsługiwana.'
          : 'Otwórz konsolę poleceniem memphis tui. To składnia komendy w konsoli.',
        [item.title],
      );
    if (item.type === 'tools')
      guide(item.title, item.text, [item.payload.name, item.payload.description]);
  }
  function entries() {
    const items = Object.entries(desktopViews)
      .filter(([id]) => id !== 'center')
      .map(([id, [title, symbol, text]]) => ({
        type: 'views',
        title,
        text,
        symbol,
        action: () => show(id),
        tag: ['agora', 'worker'].includes(id) ? 'Planowane' : '',
        id,
      }));
    if (search.value.trim()) {
      for (const [area, [name, symbol, detail]] of Object.entries(areas)) {
        if (area === 'overview') continue;
        items.push({
          type: 'views',
          title: name,
          text: detail,
          symbol,
          tag: 'Stan i zadania',
          action: () => openArea(area),
        });
      }
    }
    if (!catalog) return items;
    for (const t of catalog.tools) {
      const label = toolTitles[t.name.slice(8)] || t.name;
      const isNative = native.has(t.name);
      const routes = [];
      if (isNative) routes.push('Okno');
      if (t.surfaces.includes('gateway-mcp')) routes.push('MCP');
      if (t.surfaces.includes('gateway-inprocess')) routes.push('Brama');
      const info = [
        routes.join(' · ') || 'Poza publicznym katalogiem',
        'Tier ' + t.tier,
        t.optional ? 'Opcjonalne' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      items.push({
        type: 'tools',
        title: label,
        text: info,
        tag: t.name !== label ? t.name : '',
        symbol: 'plan',
        keywords: t.name + ' ' + t.description,
        payload: t,
        action: isNative ? () => openTool(t.name) : null,
      });
    }
    for (const c of catalog.cli)
      items.push({
        type: 'cli',
        title: 'memphis ' + c.name,
        text:
          commandHints[c.name] || (c.usage.length ? 'Składnia polecenia' : 'Nazwa w rejestrze CLI'),
        symbol: 'terminal',
        tag: 'CLI',
        keywords: c.usage.join(' '),
        payload: c,
      });
    for (const t of catalog.tui)
      items.push({
        type: 'tui',
        title: t.display,
        text:
          {
            Native: 'Wbudowane',
            Host: 'System hosta',
            Legacy: 'Zgodność wsteczna',
            Unsupported: 'Nieobsługiwane',
          }[t.route] || t.route,
        symbol: 'keyboard',
        tag: 'TUI',
        payload: t,
      });
    return items;
  }
  function render() {
    const words = normalize(search.value.trim()).split(/\s+/);
    const list = entries().filter((item) => {
      if (selected !== 'all' && item.type !== selected) return false;
      const text = normalize([item.title, item.text, item.tag, item.keywords].join(' '));
      return words.every((w) => text.includes(w));
    });
    for (const b of filters.children)
      b.setAttribute('aria-pressed', String(selected === b.dataset.tab));
    results.replaceChildren();
    results.classList.toggle('tiles', selected === 'views');
    note.textContent = !list.length
      ? 'Brak wyników. Spróbuj innej nazwy.'
      : selected === 'views'
        ? 'Wybierz obszar pracy lub wyszukaj funkcję ze wszystkich interfejsów.'
        : 'Znaleziono ' + list.length + ' · pozycje CLI, TUI i bramy pokazują sposób użycia.';
    for (const entry of list.slice(0, limit)) {
      const b = node('button', 'feature-link');
      const info = node('span');
      info.append(node('strong', '', entry.title), node('small', '', entry.text));
      const glyph = node('span', 'feature-icon');
      glyph.append(icon(entry.symbol));
      b.append(glyph, info);
      if (entry.tag) b.append(node('small', 'badge', entry.tag));
      b.append(icon('right'));
      if (entry.id) b.dataset.view = entry.id;
      b.onclick = entry.action || (() => reference(entry));
      results.append(b);
    }
    if (list.length > limit)
      results.append(
        button('Pokaż kolejne', 'down', () => {
          limit += 32;
          render();
        }),
      );
  }
  search.oninput = () => selectTab(search.value.trim() ? 'all' : 'views');
  search.onkeydown = (e) => {
    if (e.key === 'Enter') results.querySelector('.feature-link')?.click();
  };
  let request = 0;
  async function loadCenter() {
    const id = ++request;
    render();
    search.focus();
    if (catalog) return;
    try {
      const [index, tools] = await Promise.all([invoke('feature_catalog'), invoke('tools')]);
      if (id !== request) return;
      catalog = index;
      native = new Map(tools.map((t) => [t.name, t]));
      render();
    } catch {
      note.textContent = 'Nie można odczytać spisu poleceń. Widoki okna są nadal dostępne.';
    }
  }
  function find(text, tab = 'all') {
    search.value = text;
    selected = tab;
    limit = 32;
    show('center');
    center.scrollTop = 0;
    search.select();
  }
  for (const id of ['agora', 'worker']) {
    const commerce = id === 'agora';
    const target = page(id + 'View', commerce ? 'Memphis Agora' : 'Agora Worker');
    const card = node('article', 'module-note');
    const glyph = node('div', 'feature-icon');
    glyph.append(icon(commerce ? 'store' : 'box'));
    card.append(
      glyph,
      node('span', 'badge', 'Planowane'),
      node('h2', '', commerce ? 'Oferty i zamówienia' : 'Obsługa zadań Agory'),
      node(
        'p',
        'info',
        commerce
          ? 'Tutaj pojawią się katalog ofert, wyceny oraz historia zamówień. Ten profil nie ma jeszcze połączenia ze sklepem.'
          : 'Tutaj będzie można śledzić zlecenia Agory i sprawdzać potwierdzenia ich wykonania. Moduł nie jest podłączony.',
      ),
      button(
        commerce ? 'Zobacz Agora Worker' : 'Wróć do Agory',
        commerce ? 'box' : 'store',
        () => show(commerce ? 'worker' : 'agora'),
        'module-switch',
      ),
    );
    target.append(card);
    if (!commerce)
      target.append(
        button('Polecenia kolejki Memphis', 'terminal', () => find('memphis worker', 'cli')),
      );
    target.append(backButton());
  }
  const recovery = page('recoveryView', desktopViews.recovery[0]);
  const summary = node('p', 'info');
  summary.setAttribute('role', 'status');
  const pending = node('div', 'turn-list');
  const help = node('div', 'quick-actions');
  help.append(
    button('Stan i zadania', 'activity', () => show('operations')),
    button('Odśwież listę', 'refresh', () => loadRecovery()),
    button('Polecenia CLI', 'terminal', () => find('memphis recovery', 'cli')),
    button('Polecenia TUI', 'keyboard', () => find('/recovery', 'tui')),
  );
  recovery.append(help, summary, pending, backButton());
  let reviewRequest = 0;
  async function loadRecovery() {
    const requestId = ++reviewRequest;
    pending.replaceChildren();
    summary.textContent = 'Sprawdzam przerwane rozmowy…';
    try {
      const report = await invoke('recovery');
      if (requestId !== reviewRequest) return;
      if (!report) {
        summary.textContent = 'W tej bazie nie ma jeszcze rejestru tur.';
        return;
      }
      const { total, review, running, detached, turns } = report;
      summary.textContent = [
        'Do sprawdzenia · ' + review,
        'Oznaczone jako trwające · ' + running,
        'Operacje bez przypisanej tury · ' + detached,
      ].join('   /   ');
      if (running || review || detached)
        pending.append(
          node(
            'p',
            'info',
            'Upewnij się, że działanie już się zakończyło. Przed ponowieniem sprawdź jego skutki. Potwierdzenia są dostępne w konsoli Memphis.',
          ),
        );
      if (!total) pending.append(node('p', 'info', 'Brak przerwanych lub trwających tur.'));
      if (total > turns.length)
        pending.append(
          node(
            'p',
            'info',
            'Pokazano ' +
              turns.length +
              ' z ' +
              total +
              ' tur. Pełny przegląd w memphis recovery list.',
          ),
        );
      const states = {
        running: 'W toku',
        blocked: 'Zablokowana',
        interrupted: 'Przerwana',
        abandoned: 'Porzucona',
      };
      for (const turn of turns) {
        const row = node('article');
        const needsReview = turn.status !== 'running' && turn.pending > 0;
        const detail = turn.pending
          ? 'Wywołania bez znanego wyniku · ' + turn.pending
          : turn.calls
            ? 'Brak wywołań oczekujących na ocenę'
            : 'Brak zarejestrowanych wywołań';
        row.append(node('strong', '', states[turn.status]), node('span', '', detail));
        if (needsReview) row.append(node('small', 'badge', 'Do sprawdzenia'));
        if (turn.id) row.append(node('code', '', turn.id));
        if (needsReview && turn.id)
          row.append(button('Oceń turę', 'right', () => mission.review(turn.id)));
        pending.append(row);
      }
    } catch {
      if (requestId === reviewRequest)
        summary.textContent =
          'Nie można odczytać rejestru. Sprawdź memphis recovery list w terminalu.';
    }
  }
  const ops = page('operationsView', 'Stan i zadania');
  const switches = node('div', 'feature-filters area-tabs');
  switches.setAttribute('role', 'group');
  switches.setAttribute('aria-label', 'Rodzaj danych');
  let area = 'overview';
  for (const [id, [label]] of Object.entries(areas)) {
    const b = button(label, null, () => openArea(id));
    b.dataset.area = id;
    switches.append(b);
  }
  function openArea(id) {
    area = id;
    ops.scrollTop = 0;
    if (state.view === 'operations') void loadOperations();
    else show('operations');
  }
  const body = node('div', 'operations-grid');
  const freshness = node('p', 'info');
  freshness.setAttribute('role', 'status');
  ops.append(switches, freshness, body, backButton());
  const flag = (v) => (v == null ? 'Brak danych' : v ? 'Tak' : 'Nie');
  let generation = 0;
  async function loadOperations() {
    const current = ++generation;
    for (const b of switches.children)
      b.setAttribute('aria-pressed', String(b.dataset.area === area));
    freshness.textContent = 'Odczyt stanu lokalnego…';
    body.replaceChildren();
    function card(title, rows, actions = []) {
      const el = node('article');
      el.append(node('h3', '', title));
      for (const row of rows) el.append(statRow(...row));
      const links = node('div', 'quick-actions');
      for (const [label, action] of actions) links.append(button(label, null, action));
      if (actions.length) el.append(links);
      body.append(el);
    }
    try {
      if (area !== 'overview') {
        if (area === 'skills') {
          const lab = node('section', 'skill-lab');
          body.append(lab);
          void skillLab(lab);
        }
        const data = await invoke('management', { area });
        if (current !== generation) return;
        displayArea(area, data, body, card, find);
        freshness.textContent = 'Odczyt lokalny · ' + new Date().toLocaleTimeString('pl-PL');
        return;
      }
      const { backup, schedule, channels, memory, overview } = await invoke('operations');
      if (current !== generation) return;
      freshness.textContent =
        'Odczyt lokalny · ' +
        new Date().toLocaleTimeString('pl-PL') +
        ' · dane połączeń pochodzą z konfiguracji';
      const states = {
        healthy: 'Sprawdzona',
        degraded: 'Wymaga uwagi',
        failed: 'Błąd',
        'not-configured': 'Wyłączona',
        unknown: 'Brak wyniku',
      };
      card(
        'Kopie i odzyskiwanie',
        [
          ['Ostatnia kontrola', states[backup.state] || 'Brak wyniku'],
          ['Wiek wyniku', backup.ageMs == null ? null : Math.floor(backup.ageMs / 60000) + ' min'],
        ],
        [
          ['Lista kopii', () => openArea('backups')],
          ['Odzyskiwanie', () => show('recovery')],
        ],
      );
      card(
        'Harmonogram',
        [
          ['Aktywne zadania', schedule ? schedule.enabled + ' z ' + schedule.count : null],
          ['W toku', schedule?.running],
          ['Ostatni wynik z błędem', schedule?.failed],
        ],
        [
          ['Lista zadań', () => openArea('tasks')],
          ['Skrypty', () => openTool('memphis_cron_script')],
        ],
      );
      card(
        'Pamięć',
        [
          ['Wpisy dokładne', memory?.exact],
          ['Dokumenty semantyczne', memory?.semantic],
          [
            'Indeks semantyczny',
            {
              disabled: 'Wyłączony',
              loaded: 'Wczytany',
              empty: 'Pusty',
              corrupt: 'Uszkodzony',
              unreadable: 'Błąd odczytu',
              missing: 'Brak indeksu',
            }[memory?.state] || memory?.state,
          ],
          ['Indeksowane łańcuchy', memory?.chains?.length],
        ],
        [
          ['Wyszukaj', () => show('memory')],
          ['Zweryfikuj łańcuch', () => openTool('memphis_chain_verify')],
        ],
      );
      card(
        'Aktywność',
        [
          ['Sesje', overview?.sessions],
          ['Zdarzenia', overview?.cases],
          ['Bloki', overview?.blocks],
          [
            'Tryb poznawczy',
            overview?.mode === 'ConsciousCapture' ? 'Świadomy zapis' : overview?.mode,
          ],
        ],
        [
          ['Zdarzenia', () => openTool('memphis_case_query')],
          ['Propozycje', () => show('evolve')],
          ['Umiejętności homeostatu', () => openArea('skills')],
        ],
      );
      card(
        'Matrix',
        [
          ['Włączone', flag(channels?.matrix.enabled)],
          ['Serwer ustawiony', flag(channels?.matrix.homeserver)],
          ['Token ustawiony', flag(channels?.matrix.token)],
          ['Magazyn węzłów', flag(channels?.matrix.peers)],
        ],
        [['Sieć', () => find('memphis network', 'cli')]],
      );
      card(
        'Telegram',
        [
          ['Włączona brama', flag(channels?.telegram.enabled)],
          ['Konfiguracja', flag(channels?.telegram.configured)],
          ['Lista dostępu', flag(channels?.telegram.allowlist)],
          ['Dozwolone konta', channels?.telegram.allowed],
        ],
        [['Polecenia', () => find('telegram')]],
      );
    } catch (error) {
      if (current === generation) {
        if (area !== 'skills') body.replaceChildren();
        freshness.textContent =
          typeof error === 'string' ? error : 'Nie udało się odczytać stanu. Spróbuj ponownie.';
      }
    }
  }
  return { loadCenter, loadOperations, loadRecovery, find };
}
