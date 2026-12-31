/* global $, button, dialog, invoke, node, notify, state */
/* exported skillLab */
'use strict';

// Evidence carries a category and timestamps only. No raw failure, model
// response or conversation is ever turned into a proposed instruction.
async function skillLab(root, answer) {
  const templates = {
    tool_error_rate: {
      label: 'Błędy narzędzi',
      name: 'Sprawdź skutek przed ponowieniem',
      description: 'Gdy narzędzie zgłasza błąd, ustal, czy operacja mogła już zmienić dane.',
      workflow: [
        'Wskaż ostatni potwierdzony wynik i oddziel go od przypuszczeń.',
        'Jeśli skutek jest niepewny, zaproponuj sprawdzenie bez ponawiania operacji.',
        'Przed ponowną próbą opisz ryzyko duplikatu i poczekaj na zgodę.',
      ],
    },
    provider_error_rate: {
      label: 'Błędy dostawcy',
      name: 'Bezpieczny powrót do rozmowy',
      description: 'Gdy dostawca przerywa odpowiedź, ustal bezpieczny sposób kontynuacji.',
      workflow: [
        'Oddziel zakończone działania od brakującej części odpowiedzi.',
        'Zaproponuj kontynuację bez powtarzania zakończonych działań.',
        'Przed zmianą modelu opisz koszt i zakres przekazania danych. Poczekaj na decyzję.',
      ],
    },
  };
  const time = (ms) =>
    new Date(ms).toLocaleString('pl-PL', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: 'numeric',
      month: 'short',
    });
  const evidence = (source) =>
    templates[source.signal].label +
    ' · dwa pomiary ponad progiem w ciągu doby · ' +
    source.times.map(time).join(' i ');
  const actions = (...buttons) => {
    const row = node('div', 'quick-actions');
    row.append(...buttons);
    return row;
  };
  const explain = (text) => node('p', 'skill-explain', text);
  const close = () => $('modal').close();
  const cancel = () => button('Anuluj', null, close);
  const invokeLab = (revision, change) => invoke('skill_lab', { revision, change });
  let revision;
  let busy = false;

  function modal(title) {
    const pane = node('div', 'skill-pane');
    dialog(title).append(pane);
    $('modal').scrollTop = 0;
    return pane;
  }

  function confirm(pane, label, change, next) {
    const error = node('div', 'form-error');
    error.setAttribute('role', 'alert');
    const commit = button(
      label,
      'check',
      async () => {
        if (busy) return;
        busy = true;
        commit.disabled = true;
        const session = state.session;
        try {
          const result = await invokeLab(revision, change);
          if (next) {
            if (pane.isConnected && $('modal').open) next(result, session);
          } else {
            if (pane.isConnected) close();
            if (root) render(result);
            else notify('Zapisano w profilu. Otwórz Stan i zadania → Umiejętności.');
          }
        } catch (e) {
          error.textContent = String(e);
        } finally {
          busy = false;
          commit.disabled = false;
        }
      },
      'primary',
    );
    pane.append(error, commit);
  }

  function editor(source = null, input = source && templates[source.signal]) {
    const pane = modal(source ? 'Propozycja homeostatu' : 'Nowa umiejętność');
    if (source) pane.append(explain(evidence(source)));
    if (answer)
      pane.append(
        explain(
          'To tekst z odpowiedzi modelu. Usuń dane prywatne i zostaw tylko sprawdzone kroki. Każdy wiersz stanie się osobnym krokiem.',
        ),
      );
    const field = (label, key, limit, rows) => {
      const wrap = node('label', 'mc-field', label);
      const el = node(rows ? 'textarea' : 'input');
      el.name = key;
      el.maxLength = limit;
      if (rows) el.rows = rows;
      el.value = key === 'workflow' ? (input?.workflow || []).join('\n') : input?.[key] || '';
      wrap.append(el);
      pane.append(wrap);
      return el;
    };
    const name = field('Nazwa', 'name', 80);
    const description = field('Kiedy i po co jej użyć?', 'description', 240);
    const steps = field('Kroki · po jednym w wierszu, maksymalnie 8', 'workflow', 2407, 7);
    const error = node('div', 'form-error');
    error.setAttribute('role', 'alert');
    pane.append(
      explain('Nie wpisuj sekretów. Treść pozostaje w formularzu do chwili potwierdzenia zapisu.'),
      error,
      button(
        'Sprawdź skutki',
        'right',
        () => {
          const workflow = steps.value
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean);
          if (
            !name.value.trim() ||
            !description.value.trim() ||
            !workflow.length ||
            workflow.length > 8 ||
            workflow.some((s) => s.length > 300)
          ) {
            error.textContent = 'Wypełnij wszystkie pola. Każdy krok może mieć do 300 znaków.';
            return;
          }
          const skill = {
            name: name.value.trim(),
            description: description.value.trim(),
            workflow,
            source,
          };
          const preview = modal('Przed zapisaniem');
          details(preview, skill);
          preview.append(
            explain(
              'Zapis w lokalnej bazie Desktop dla tego profilu, bez dodatkowego szyfrowania. Usuń wpis w dowolnej chwili.',
            ),
            explain(
              'Bez instalacji w całym Memphis, zmian uprawnień, uruchamiania narzędzi ani wywołania modelu. Treść dołączysz ręcznie do wybranej wiadomości.',
            ),
            explain(
              'Po wysłaniu instrukcja trafi do wybranego modelu i zwiększy liczbę tokenów. Usunięcie wpisu nie cofnie wysłanych wiadomości.',
            ),
            button('Wróć do edycji', 'left', () => editor(source, skill)),
          );
          confirm(preview, 'Zapisz w tym profilu', { kind: 'save', ...skill });
          preview.append(cancel());
        },
        'primary',
      ),
      cancel(),
    );
    name.focus();
  }

  function details(pane, skill) {
    const steps = node('ol');
    for (const step of skill.workflow) steps.append(node('li', '', step));
    pane.append(node('strong', '', skill.name), explain(skill.description), steps);
  }

  function choice(title, text, label, change, next) {
    const pane = modal(title);
    pane.append(explain(text));
    confirm(pane, label, change, next);
    pane.append(cancel());
  }

  function openSkill(skill) {
    const { id, paused } = skill;
    const pane = modal('Umiejętność lokalna');
    details(pane, skill);
    if (skill.source) pane.append(explain(evidence(skill.source)));
    if (!paused) {
      pane.append(
        explain(
          'Wstawienie dopisze kroki do lokalnego szkicu. Dopiero wysłanie przekazuje je wybranemu modelowi, zużywa tokeny i może prowadzić do wywołań narzędzi zgodnie z bieżącymi uprawnieniami.',
        ),
      );
      confirm(pane, 'Wstaw do szkicu rozmowy', { kind: 'prepare', id }, ({ text }, session) => {
        if (state.busy || state.loading || session !== state.session)
          throw Error('Sprawdź aktywną rozmowę i spróbuj ponownie.');
        const prompt = $('prompt');
        if (prompt.value.includes(text)) throw Error('Ta instrukcja jest już w szkicu.');
        const updated = prompt.value ? prompt.value + '\n\n' + text : text;
        if (updated.length > 32000) throw Error('Szkic przekroczyłby 32 000 znaków.');
        close();
        window.show('chat');
        prompt.value = updated;
        prompt.dispatchEvent(new window.Event('input'));
        prompt.focus();
        notify('Dodano do szkicu. Wiadomość czeka na wysłanie.');
      });
      pane.append(
        button('Eksportuj pakiet…', 'box', () =>
          choice(
            'Eksport lokalny · Tier 2',
            'Zapiszesz manifest.json i SKILL.md w katalogu danych Desktop. Pakiet zawiera instrukcję bez narzędzi i bez pomiarów. Kopia pozostanie po usunięciu wpisu. Instalacja w Memphis wymaga osobnej decyzji.',
            'Zapisz dwa pliki',
            { kind: 'export', id },
            ({ file }) => {
              const done = modal('Zapisano szkic pakietu');
              done.append(
                explain('Ścieżka względem XDG_DATA_HOME (domyślnie ~/.local/share)'),
                node('code', '', file),
                button('Zamknij', null, close),
              );
            },
          ),
        ),
      );
    }
    pane.append(
      button(paused ? 'Wznów…' : 'Wstrzymaj…', null, () =>
        choice(
          skill.name,
          paused
            ? 'Ponownie udostępnisz ręczne wstawianie i eksport.'
            : 'Wstrzymasz kolejne wstawienia i eksport. Dotychczasowe szkice, wiadomości i kopie pozostaną.',
          paused ? 'Wznów' : 'Wstrzymaj',
          { kind: 'pause', id, paused: !paused },
        ),
      ),
    );
    if (!paused) {
      pane.append(
        explain('Czy instrukcja pomogła? Zapamiętamy tylko Twoją ostatnią ocenę.'),
        button('Pomogła', 'check', () =>
          choice(skill.name, 'Zapiszesz pozytywną ocenę w tym profilu.', 'Zapisz ocenę', {
            kind: 'feedback',
            id,
            helpful: true,
          }),
        ),
        button('Nie pomogła · wstrzymaj…', 'stop', () =>
          choice(
            skill.name,
            'Zapiszesz negatywną ocenę i wstrzymasz kolejne użycia. Możesz wznowić je ręcznie.',
            'Oceń i wstrzymaj',
            { kind: 'feedback', id, helpful: false },
          ),
        ),
      );
    }
    pane.append(
      button('Utwórz wariant', 'copy', () =>
        editor(null, {
          name: '',
          description: skill.description,
          workflow: skill.workflow,
        }),
      ),
      button('Usuń z profilu…', 'x', () =>
        choice(
          skill.name,
          'Usuniesz lokalną instrukcję i ocenę. Pozostaną wcześniejsze wiadomości, szkice, kopie oraz skutki wykonanych działań.' +
            (skill.source ? ' Podobną propozycję ukryjemy na dobę.' : ''),
          'Usuń z profilu',
          { kind: 'remove', id },
        ),
      ),
    );
  }

  function render(data) {
    revision = data.revision;
    const heading = node('div', 'skill-heading');
    const label = node('div');
    label.append(node('small', '', 'HOMEOSTAT'), node('h2', '', 'Twoje umiejętności'));
    heading.append(
      label,
      button('Utwórz własną', 'plus', () => editor(), 'primary'),
    );
    root.replaceChildren(heading);
    if (!data.proposals.length)
      root.append(
        explain(
          data.measured
            ? 'Brak nowych propozycji. Homeostat szuka dwóch różnych błędów tej samej klasy ponad progiem w ciągu doby.'
            : 'Brak pomiarów homeostatu. Możesz samodzielnie przygotować instrukcję do rozmowy.',
        ),
      );
    for (const source of data.proposals) {
      const item = node('div', 'skill-proposal');
      item.append(
        node('strong', '', templates[source.signal].name),
        explain(evidence(source)),
        actions(
          button('Przejrzyj i zmień', 'right', () => editor(source), 'module-switch'),
          button('Odrzuć na dobę', null, () =>
            choice(
              'Odłóż propozycję',
              'Przez 24 godziny ukryjemy tę klasę propozycji w profilu. Nadzór i alerty pozostaną włączone.',
              'Odrzuć na dobę',
              { kind: 'dismiss', source },
            ),
          ),
        ),
      );
      root.append(item);
    }
    for (const skill of data.skills) {
      const row = node('div', 'skill-row');
      const info = node('div');
      const opinion =
        skill.helpful == null ? 'bez oceny' : skill.helpful ? 'pomogła' : 'nie pomogła';
      info.append(
        node('strong', '', skill.name),
        explain((skill.paused ? 'Wstrzymana' : 'Do użycia ręcznie') + ' · ' + opinion),
      );
      row.append(
        info,
        button('Otwórz', 'right', () => openSkill(skill), 'module-switch'),
      );
      root.append(row);
    }
  }

  try {
    const snapshot = await invokeLab(0, null);
    if (root) render(snapshot);
    else if (state.view === 'chat' && !$('modal').open) {
      revision = snapshot.revision;
      editor(null, { workflow: answer.split('\n') });
    }
  } catch (e) {
    if (!root) return notify(e);
    root.replaceChildren(
      explain(String(e)),
      button('Spróbuj ponownie', 'refresh', () => skillLab(root)),
    );
  }
}
