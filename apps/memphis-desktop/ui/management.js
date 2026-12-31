/* global button, node */
/* exported areas, displayArea */
'use strict';

// Registry projections stay read-only. The Desktop skill editor has a separate route.
const areas = {
  overview: ['Przegląd', 'activity'],
  tasks: ['Zadania', 'plan', 'Harmonogram i ostatni wynik', 'schedule'],
  backups: ['Kopie', 'layers', 'Lokalne archiwa i pliki sum kontrolnych', 'backup'],
  skills: [
    'Umiejętności',
    'box',
    'Homeostat, tworzenie umiejętności i rejestr instalacji',
    'skills',
  ],
  apps: ['Aplikacje', 'grid', 'Stan zapisany w rejestrze aplikacji', 'apps'],
  budget: ['Budżety', 'reason', 'Rezerwacje tokenów według dostawcy', 'budget'],
  audit: ['Audyt', 'lock', 'Ostatnie zdarzenia bezpieczeństwa', 'audit'],
  system: ['System', 'activity', 'Usługa, komputer i węzły federacji', 'service'],
};

function displayArea(area, data, grid, card, find) {
  const number = (value) => (value == null ? null : value.toLocaleString('pl-PL'));
  const allowance = (used, cap) => {
    if (cap === 'invalid') return number(used) + ' · błędny limit';
    if (cap == null) return number(used) + ' · brak limitu w konfiguracji';
    return number(used) + ' z ' + number(cap) + (used >= cap ? ' · limit osiągnięty' : '');
  };
  const date = (value) =>
    value == null
      ? null
      : new Date(value).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
  const info = node('div', 'area-summary');
  const descriptions = {
    tasks:
      'Dane z harmonogramu. Numery odpowiadają kolejności zadań w pliku. Godziny podano w czasie lokalnym.',
    backups:
      'Pliki według daty modyfikacji. Obecność pliku SHA-256 nie potwierdza poprawności archiwum.',
    skills:
      'Instalacje zapisane w rejestrze umiejętności. Sam wpis nie potwierdza gotowości do wykonania.',
    apps: 'Ostatni zapis w rejestrze aplikacji. Bieżący stan procesów może się różnić.',
    budget:
      'Tylko rezerwacje odnotowane w rejestrze. Dzień i miesiąc według UTC. Obie sumy obejmują również wcześniejsze nierozliczone rezerwacje.',
    audit: 'Do 100 ostatnich wpisów z końca bieżącego dziennika bezpieczeństwa (do 256 KiB).',
    system:
      'Stan usługi użytkownika i tego komputera. Liczniki federacji pochodzą z bazy, bez łączenia się z innymi węzłami.',
  };
  info.append(
    node('p', 'info', descriptions[area]),
    button(
      'Polecenia CLI',
      'terminal',
      () => find('memphis ' + areas[area][3], 'cli'),
      'module-switch',
    ),
  );
  grid.append(info);
  if (data == null) {
    grid.append(
      node(
        'p',
        'info',
        area === 'skills'
          ? 'Brak rejestru instalacji. Biblioteka Desktop działa niezależnie.'
          : 'Brak lokalnego źródła danych dla tej zakładki.',
      ),
    );
    return;
  }
  if (area === 'system') {
    const states = {
      active: 'Aktywna',
      inactive: 'Nieaktywna',
      activating: 'Uruchamianie',
      deactivating: 'Zatrzymywanie',
      failed: 'Błąd',
      reloading: 'Przeładowanie',
      maintenance: 'Konserwacja',
      unknown: 'Nieznany',
    };
    card('Usługa użytkownika', [
      ['memphis.service', states[data.unit] || 'Brak odczytu systemd'],
      ['Okno aplikacji', 'Lokalny silnik'],
    ]);
    card('Ten komputer', [
      ['Architektura', data.arch],
      ['Dostępne wątki CPU', data.cpus],
      [
        'Pamięć RAM',
        data.memoryKiB == null
          ? null
          : number(Math.round((data.memoryKiB / 1048576) * 10) / 10) + ' GiB',
      ],
    ]);
    card('Węzły federacji', [
      ['Zarejestrowane', data.peers?.total],
      ['Dostępne według rejestru', data.peers?.online],
      ['Niedostępne według rejestru', data.peers?.offline],
    ]);
    return;
  }
  if (area === 'audit') {
    card('Zdarzenia', [
      ['Dozwolone', data.allowed],
      ['Zablokowane', data.blocked],
      ['Złagodzone', data.mitigated],
      ['Błędy', data.error],
    ]);
    card('Odczyt dziennika', [
      ['Ostatni rozpoznany wpis', date(data.latest)],
      ['Nierozpoznane wpisy', data.invalid],
    ]);
    return;
  }
  if (!data.length) {
    grid.append(node('p', 'info', 'Brak wpisów w tym rejestrze.'));
    return;
  }
  const filters = node('div', 'area-controls');
  const count = node('small');
  const input = node('input');
  input.type = 'search';
  input.placeholder = 'Filtruj wyniki…';
  input.setAttribute('aria-label', 'Filtruj wyniki');
  filters.append(input, count);
  grid.append(filters);
  const items = data.map((item) => {
    if (area === 'tasks') {
      const kind = {
        shell: 'Skrypt',
        http: 'HTTP',
        reflection: 'Refleksja',
        builtin: 'Zadanie wbudowane',
        'git-pull-build': 'Aktualizacja i budowa',
      };
      const status = {
        running: 'W toku',
        success: 'Sukces',
        failed: 'Błąd',
        timed_out: 'Przekroczony czas',
        pending: 'Oczekuje',
        skipped: 'Pominięto',
      };
      return [
        (kind[item.kind] || 'Zadanie') + ' · ' + item.index,
        [
          ['Harmonogram', item.enabled ? 'Aktywny' : 'Wyłączony'],
          ['Następny termin', item.enabled ? date(item.next) : '—'],
          ['Ostatnie uruchomienie', date(item.last)],
          ['Wynik', status[item.status] || 'Brak wyniku'],
          ['Uruchomienia', item.runs],
        ],
      ];
    }
    if (area === 'backups') {
      return [
        date(item.modified),
        [
          ['Rozmiar', number(item.bytes) + ' B'],
          ['Plik SHA-256', item.checksumFile ? 'Obecny' : 'Brak'],
        ],
      ];
    }
    if (area === 'budget') {
      return [
        item.provider,
        [
          ['Dzisiaj · tokeny', allowance(item.day, item.dailyCap)],
          ['W tym miesiącu · tokeny', allowance(item.month, item.monthlyCap)],
          ['Rezerwacje w toku', number(item.pending)],
          ['Nieznany wynik', number(item.unknown)],
        ],
      ];
    }
    const rows = [
      ['Identyfikator', item.id],
      ['Instalacja', item.installed ? 'Tak' : 'Nie'],
    ];
    if (area === 'apps') {
      const states = {
        installed: 'Zainstalowana',
        planned: 'Planowana',
        stopped: 'Zatrzymana',
        running: 'Uruchomiona',
        unknown: 'Nieznany',
      };
      rows.push(
        ['Stan', states[item.state]],
        ['Ostatnia operacja', item.ok == null ? null : item.ok ? 'Sukces' : 'Błąd'],
      );
    } else rows.push(['Narzędzia', item.tools]);
    rows.push(['Aktualizacja', date(item.updated)]);
    return [item.name, rows];
  });
  const normalize = (s) =>
    s
      .toLocaleLowerCase('pl')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replaceAll('ł', 'l');
  let limit = 24;
  function render() {
    while (filters.nextSibling) filters.nextSibling.remove();
    const query = normalize(input.value.trim());
    const matches = items.filter((row) => normalize(row.flat(2).join(' ')).includes(query));
    count.textContent = 'Wyniki · ' + matches.length + ' / ' + items.length;
    for (const [name, rows] of matches.slice(0, limit)) card(name, rows);
    if (matches.length > limit)
      grid.append(
        button(
          'Pokaż kolejne',
          'down',
          () => {
            limit += 24;
            render();
          },
          'module-switch',
        ),
      );
  }
  input.oninput = () => {
    limit = 24;
    render();
  };
  render();
}
