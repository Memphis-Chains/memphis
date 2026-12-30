/* global $, button, dialog, icon, invoke, node, notify, paths, recent, state, title, busy, createWorkspace, desktopViews, mission, refresh, toolTitles */
'use strict';
// Kokpit okna Memphis: Narzędzia, Terminal, Pliki i media, Dostawcy,
// Vault, Propozycje, Ustawienia oraz tryby wyszukiwania pamięci.
// Korzysta z globalnych funkcji z app.js (node, icon, button, dialog,
// notify, state, title, recent, invoke) — app.js ładuje się pierwszy.
(() => {
  const main = document.querySelector('main');
  const railNav = document.querySelector('#rail nav');
  const modal = $('modal');
  const out = {
    perms: null,
    tools: null,
    dir: '',
    listing: null,
    providers: null,
    system: null,
    requests: null,
  };

  paths.folder = 'M3 7q0-2 2-2h4l2 2h8q2 0 2 2v9q0 2-2 2H5q-2 0-2-2z';
  paths.gear =
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 13.5l1.6 1-2 3.4-1.8-.6a7 7 0 0 1-1.6 1l-.3 1.9h-4l-.3-1.9a7 7 0 0 1-1.6-1l-1.8.6-2-3.4 1.6-1a7 7 0 0 1 0-1.9l-1.6-1 2-3.4 1.8.6a7 7 0 0 1 1.6-1l.3-1.9h4l.3 1.9a7 7 0 0 1 1.6 1l1.8-.6 2 3.4-1.6 1a7 7 0 0 1 0 1.9z';
  paths.terminal = 'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2zM7 10l3 2-3 2m5 0h4';
  paths.lock = 'M6 11h12v9H6zm3 0V8a3 3 0 0 1 6 0v3';
  paths.plug = 'M9 3v6m6-6v6M7 9h10v3a5 5 0 0 1-10 0zm5 8v4';

  const page = (id, heading) => {
    const section = node('section', 'page');
    section.id = id;
    section.hidden = true;
    section.append(node('h1', '', heading));
    main.insertBefore(section, $('toast'));
    return section;
  };
  const backButton = () => button('Wróć do rozmowy', 'left', () => show('chat'), 'back');

  // --- panel boczny ---
  const sidebar = {};
  paths.grid = 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z';
  paths.store =
    'M4 10v11h16V10M2 9l2-6h16l2 6a3 3 0 0 1-5 2 3 3 0 0 1-5 0 3 3 0 0 1-5 0 3 3 0 0 1-5-2zM9 21v-6h6v6';
  for (const key of ['mission', 'center', 'tools', 'files', 'operations', 'agora', 'settings']) {
    const [label, symbol] = desktopViews[key];
    const b = node('button');
    b.id = 'nav-' + key;
    b.type = 'button';
    b.append(icon(symbol), node('span', '', label));
    b.onclick = () => show(key);
    if (key === 'mission') b.append(node('kbd', '', 'Alt D'));
    if (key === 'center') b.append(node('kbd', '', 'Ctrl P'));
    if (key === 'agora') b.append(node('small', 'module-tag', 'Plan'));
    if (key === 'settings') $('rail').insertBefore(b, $('engine'));
    else railNav.append(b);
    sidebar[key] = b;
  }

  // --- wspólny podgląd wyniku narzędzia ---
  // Narzędzia zwracają payload w kopercie <tool_output tool="…">…</tool_output>.
  // Widok Narzędzia pokazuje kopertę jako JSON; Terminal i reszta widoków — po rozpakowaniu.
  function unwrap(payload) {
    const text = String(payload ?? '');
    const match = text.match(/<tool_output[^>]*>\s*([\s\S]*?)\s*<\/tool_output>/);
    const body = match ? match[1] : text;
    try {
      return { ok: true, value: JSON.parse(body) };
    } catch {
      return { ok: false, value: body };
    }
  }
  function pretty(payload) {
    let text = String(payload ?? '');
    const inner = unwrap(payload);
    if (inner.ok || /[{}]/.test(text)) {
      try {
        text = JSON.stringify(inner.ok ? inner.value : JSON.parse(text), null, 2);
      } catch {
        // Not JSON — show the raw payload.
      }
    }
    return text;
  }

  // --- Narzędzia ---
  const toolsView = page('toolsView', 'Narzędzia');
  const toolsNote = node('p', '');
  const toolsFilter = node('input');
  toolsFilter.type = 'search';
  toolsFilter.placeholder = 'Filtruj narzędzia…';
  toolsFilter.setAttribute('aria-label', 'Filtruj narzędzia');
  const toolsList = node('div', 'cards');
  const toolsOut = node('div', 'tool-out');
  toolsOut.hidden = true;
  toolsView.append(toolsNote, toolsFilter, toolsList, toolsOut, backButton());

  // Optional fields stay absent until the operator supplies them.
  function argumentEditor(schema) {
    const form = node('div', 'tool-fields');
    const raw = node('textarea', 'args');
    raw.rows = 8;
    raw.hidden = true;
    raw.spellcheck = false;
    raw.setAttribute('aria-label', 'Argumenty JSON');
    const fields = [];
    const names = {
      query: 'Zapytanie',
      content: 'Treść',
      tags: 'Tagi',
      title: 'Tytuł',
      choice: 'Decyzja',
      context: 'Kontekst',
      chain: 'Łańcuch',
      limit: 'Limit',
      action: 'Działanie',
      path: 'Ścieżka',
      command: 'Polecenie',
      pattern: 'Wzorzec',
      url: 'Adres URL',
      updates: 'Zmiany',
    };
    for (const [key, spec] of Object.entries(schema?.properties || {})) {
      const required = schema.required?.includes(key);
      const kind = spec.type || 'json';
      const json = ['array', 'object', 'json'].includes(kind);
      const label = node('label', 'tool-field');
      label.append(
        node('span', '', (names[key] || key) + (required ? ' *' : '') + (json ? ' · JSON' : '')),
      );
      const options = spec.enum || (kind === 'boolean' ? [true, false] : null);
      const input = node(
        options
          ? 'select'
          : json || ['content', 'context', 'choice'].includes(key)
            ? 'textarea'
            : 'input',
      );
      if (options) {
        input.append(new Option('Wybierz…', ''));
        for (const v of options) input.append(new Option(String(v), String(v)));
      } else if (['integer', 'number'].includes(kind)) {
        input.type = 'number';
        input.step = kind === 'integer' ? '1' : 'any';
        if (spec.minimum != null) input.min = String(spec.minimum);
        if (spec.maximum != null) input.max = String(spec.maximum);
      } else if (spec.maxLength) input.maxLength = spec.maxLength;
      if (spec.default != null) input.placeholder = String(spec.default);
      else if (json) input.placeholder = kind === 'array' ? '[]' : '{}';
      if (spec.description) input.title = spec.description;
      input.name = key;
      input.required = Boolean(required);
      label.append(input);
      if (spec.description) label.append(node('small', '', spec.description));
      form.append(label);
      fields.push({ key, kind, json, input });
    }
    function read(validate) {
      if (!raw.hidden) {
        const value = JSON.parse(raw.value);
        if (!value || Array.isArray(value) || typeof value !== 'object')
          throw Error('Podaj obiekt JSON.');
        return value;
      }
      const result = {};
      for (const { key, kind, json, input } of fields) {
        if (validate && !input.reportValidity()) throw Error('Sprawdź pole ' + key + '.');
        if (!input.value.trim()) {
          if (validate && input.required) throw Error('Uzupełnij pole ' + key + '.');
          continue;
        }
        let value = input.value;
        if (json) {
          try {
            value = JSON.parse(value);
          } catch {
            throw Error('Sprawdź JSON w polu ' + key + '.');
          }
          if (
            kind !== 'json' &&
            (kind === 'array'
              ? !Array.isArray(value)
              : !value || Array.isArray(value) || typeof value !== 'object')
          )
            throw Error('Niewłaściwy typ pola ' + key + '.');
        } else if (kind === 'boolean') value = value === 'true';
        else if (['integer', 'number'].includes(kind)) value = Number(value);
        result[key] = value;
      }
      return result;
    }
    const toggle = button('Edytuj jako JSON', 'code', () => {
      try {
        if (raw.hidden) {
          raw.value = JSON.stringify(read(false), null, 2);
          raw.hidden = false;
          form.hidden = true;
          toggle.querySelector('span').textContent = 'Pokaż formularz';
          raw.focus();
        } else {
          const values = read(false);
          if (Object.keys(values).some((key) => !fields.some((f) => f.key === key)))
            throw Error('Dodatkowe pola można edytować tylko w JSON.');
          for (const { key, json, input } of fields)
            input.value =
              values[key] == null ? '' : json ? JSON.stringify(values[key]) : String(values[key]);
          raw.hidden = true;
          form.hidden = false;
          toggle.querySelector('span').textContent = 'Edytuj jako JSON';
        }
      } catch (error) {
        const status = modal.querySelector('.form-error');
        if (status)
          status.textContent =
            error instanceof SyntaxError ? 'Sprawdź poprawność JSON.' : error.message;
      }
    });
    return { read: () => read(true), form, raw, toggle };
  }

  function showResult(name, result) {
    toolsOut.hidden = false;
    toolsOut.replaceChildren(node('h2', '', name));
    const text = result.ok ? pretty(result.output) : String(result.error ?? 'Błąd');
    toolsOut.append(node('pre', '', text || '(pusty wynik)'));
    toolsOut.scrollIntoView({ block: 'nearest' });
  }

  function runDialog(tool) {
    if (busy()) return;
    modal.classList.add('wide');
    const box = dialog((toolTitles[tool.name.slice(8)] || tool.name) + '  ·  Tier ' + tool.tier);
    const desc = node('p', 'info', tool.description || '');
    const editor = argumentEditor(tool.input_schema);
    const feedback = node('p', 'form-error');
    feedback.setAttribute('role', 'alert');
    const go = button('Uruchom', 'send', run, 'primary');
    async function run() {
      let args;
      try {
        args = editor.read();
        feedback.textContent = '';
      } catch (error) {
        feedback.textContent =
          error instanceof SyntaxError ? 'Argumenty muszą być poprawnym JSON-em.' : error.message;
        return;
      }
      go.disabled = true;
      go.querySelector('span').textContent = 'Uruchamiam…';
      try {
        const result = await invoke('run_tool', { name: tool.name, args });
        modal.close();
        showResult(tool.name, result);
      } catch (error) {
        notify(String(error));
      } finally {
        go.disabled = false;
        go.querySelector('span').textContent = 'Uruchom';
      }
    }
    box.append(
      desc,
      editor.form,
      editor.raw,
      editor.toggle,
      feedback,
      go,
      node('p', 'info', 'Każde uruchomienie wymaga zgody silnika. Pole oznaczone * jest wymagane.'),
    );
    (editor.form.querySelector('input,textarea,select') || editor.toggle).focus();
  }

  function renderTools() {
    const tier = out.perms?.tier;
    toolsNote.textContent =
      'Katalog narzędzi Memphis. Poziom uprawnień okna: Tier ' +
      (tier ?? '—') +
      '. Ostateczną zgodę sprawdza silnik.';
    const filter = toolsFilter.value.trim().toLocaleLowerCase('pl');
    toolsList.replaceChildren();
    let shown = 0;
    for (const tool of out.tools || []) {
      const label = toolTitles[tool.name.slice(8)] || tool.name;
      const haystack = (label + ' ' + tool.name + ' ' + (tool.description || '')).toLocaleLowerCase(
        'pl',
      );
      if (filter && !haystack.includes(filter)) continue;
      shown++;
      const card = node('article');
      const head = node('div', 'tool-head');
      head.append(
        node('strong', '', label),
        node('span', 'badge t' + tool.tier, 'Tier ' + tool.tier),
      );
      if (tool.read_only) head.append(node('span', 'badge ro', 'tylko odczyt'));
      if (tier == null || tool.tier > tier) head.append(node('span', 'badge off', 'zablokowane'));
      const prepare = button('Otwórz', 'right', () => runDialog(tool), 'module-switch');
      prepare.disabled = tier == null || tool.tier > tier;
      head.append(prepare);
      card.append(head, node('small', '', tool.name));
      if (!toolTitles[tool.name.slice(8)] && tool.description)
        card.append(node('p', 'info', tool.description));
      toolsList.append(card);
    }
    if (!shown) toolsList.append(node('p', 'info', 'Brak narzędzi pasujących do filtra.'));
  }
  toolsFilter.oninput = renderTools;

  async function openTool(name) {
    if (busy()) return;
    try {
      const [tools, perms] = await Promise.all([invoke('tools'), invoke('permissions')]);
      const tool = tools.find((t) => t.name === name);
      if (!tool) return notify('Tego narzędzia nie ma w bieżącym silniku.');
      if (tool.tier > perms.tier) return notify('Wymagany poziom Tier ' + tool.tier + '.');
      out.perms = perms;
      out.tools = tools;
      show('tools');
      runDialog(tool);
    } catch {
      notify('Nie można sprawdzić dostępności narzędzia.');
    }
  }
  async function loadTools() {
    try {
      out.perms = await invoke('permissions');
    } catch {
      out.perms = null;
    }
    if (out.tools) {
      renderTools();
      return;
    }
    toolsList.replaceChildren(node('p', 'info', 'Wczytuję katalog narzędzi…'));
    try {
      out.tools = await invoke('tools');
      renderTools();
    } catch (error) {
      toolsList.replaceChildren(node('p', 'info', String(error)));
    }
  }

  // --- Terminal ---
  const termView = page('terminalView', 'Terminal');
  termView.append(
    node(
      'p',
      'info',
      'Polecenia uruchamiane przez memphis_exec na tym komputerze. Wymaga Tier 2. Limit 256 znaków na polecenie.',
    ),
  );
  const termForm = node('form', 'files-bar');
  const termInput = node('input');
  termInput.type = 'text';
  termInput.maxLength = 256;
  termInput.placeholder = 'np. ls ~/memphis';
  termInput.setAttribute('aria-label', 'Polecenie');
  const termGo = node('button', 'primary', 'Uruchom');
  termGo.type = 'submit';
  termForm.append(termInput, termGo);
  const termOut = node('div', 'tool-out');
  termOut.hidden = true;
  const termHistory = node('div', 'file-list');
  termHistory.hidden = true;
  termView.append(termForm, termOut, termHistory, backButton());
  const termLog = [];

  async function runCommand(command) {
    if (!command.trim()) return;
    if (termLog[0] !== command) {
      const at = termLog.indexOf(command);
      if (at !== -1) termLog.splice(at, 1);
      termLog.unshift(command);
      if (termLog.length > 40) termLog.pop();
    }
    renderTermHistory();
    termOut.hidden = false;
    termOut.replaceChildren(node('h2', '', command), node('pre', '', 'Uruchamiam…'));
    try {
      const result = await invoke('run_tool', { name: 'memphis_exec', args: { command } });
      termOut.replaceChildren(node('h2', '', command));
      if (!result.ok) {
        termOut.append(node('pre', '', String(result.error ?? 'Błąd')));
        return;
      }
      const inner = unwrap(result.output);
      const data = inner.value;
      if (data && typeof data === 'object' && 'stdout' in data) {
        const head = node('div', 'tool-head');
        head.append(
          node('span', 'badge ' + (data.exitCode === 0 ? 'ok' : 'off'), 'exit ' + data.exitCode),
        );
        if (data.truncated) head.append(node('span', 'badge off', 'obcięty'));
        termOut.append(head);
        if (data.stdout) termOut.append(node('pre', '', data.stdout));
        if (data.stderr) termOut.append(node('pre', 'err', data.stderr));
        if (!data.stdout && !data.stderr) termOut.append(node('p', 'info', 'Brak wyjścia.'));
      } else {
        termOut.append(node('pre', '', pretty(result.output)));
      }
    } catch (error) {
      termOut.replaceChildren(node('h2', '', command), node('pre', '', String(error)));
    }
  }
  function renderTermHistory() {
    termHistory.hidden = !termLog.length;
    termHistory.replaceChildren();
    for (const command of termLog) {
      const b = node('button');
      b.type = 'button';
      b.append(icon('terminal'), node('span', '', command));
      b.onclick = () => {
        termInput.value = command;
        termInput.focus();
      };
      termHistory.append(b);
    }
  }
  termForm.onsubmit = (event) => {
    event.preventDefault();
    const command = termInput.value.trim();
    if (!command) return;
    termInput.value = '';
    void runCommand(command);
  };

  // --- Pliki i media ---
  const filesView = page('filesView', 'Pliki i media');
  filesView.append(
    node(
      'p',
      'info',
      'Podgląd obrazów, wideo, dźwięku i tekstu prosto z dysku. Odczyt wymaga Tier 2.',
    ),
  );
  const filesBar = node('div', 'files-bar');
  const pathInput = node('input');
  pathInput.type = 'text';
  pathInput.placeholder = 'Ścieżka, np. ~/Pictures';
  pathInput.setAttribute('aria-label', 'Ścieżka katalogu');
  const goBtn = button('Idź', 'right', () => loadDir(pathInput.value.trim()));
  const upBtn = button('W górę', 'left', () => loadDir(out.listing?.parent || '~'));
  filesBar.append(pathInput, goBtn, upBtn);
  const split = node('div', 'files-split');
  const fileList = node('div', 'file-list');
  const preview = node('div', 'preview');
  split.append(fileList, preview);
  filesView.append(filesBar, split, backButton());
  pathInput.onkeydown = (event) => {
    if (event.key === 'Enter') loadDir(pathInput.value.trim());
  };

  function humanSize(n) {
    if (!n) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let v = n;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return (i ? v.toFixed(1) : v) + ' ' + units[i];
  }

  const mediaUrl = (path) =>
    'memphis-media://localhost' + path.split('/').map(encodeURIComponent).join('/');

  async function openFile(entry) {
    preview.replaceChildren(node('small', 'name', entry.path));
    preview.append(
      button('Przypnij do projektu', 'plan', () => mission.attach('file', entry.path)),
    );
    const url = mediaUrl(entry.path);
    if (/^image\//.test(entry.kind)) {
      const img = node('img');
      img.src = url;
      img.alt = entry.name;
      preview.append(img);
      return;
    }
    if (/^video\//.test(entry.kind)) {
      const video = node('video');
      video.controls = true;
      video.preload = 'metadata';
      video.src = url;
      preview.append(video);
      return;
    }
    if (/^audio\//.test(entry.kind)) {
      const audio = node('audio');
      audio.controls = true;
      audio.src = url;
      preview.append(audio);
      return;
    }
    if (/^text\/|^application\/json$/.test(entry.kind)) {
      try {
        const result = await invoke('run_tool', {
          name: 'memphis_code_read',
          args: { path: entry.path },
        });
        if (!result.ok) {
          preview.append(node('p', 'info', String(result.error)));
          return;
        }
        const inner = unwrap(result.output);
        let text =
          inner.ok && inner.value && typeof inner.value === 'object'
            ? (inner.value.content ?? inner.value.text ?? JSON.stringify(inner.value, null, 2))
            : String(inner.value ?? result.output ?? '');
        preview.append(node('pre', '', text));
      } catch (error) {
        preview.append(node('p', 'info', String(error)));
      }
      return;
    }
    preview.append(node('p', 'info', 'Brak podglądu dla ' + entry.kind + '.'));
  }

  function renderList() {
    fileList.replaceChildren();
    const data = out.listing;
    if (!data) return;
    const entries = data.entries.filter((entry) => !entry.hidden);
    if (!entries.length) fileList.append(node('p', 'info', 'Katalog jest pusty.'));
    for (const entry of entries) {
      const b = node('button', entry.dir ? 'dir' : '');
      b.type = 'button';
      b.append(icon(entry.dir ? 'folder' : 'box'), node('span', '', entry.name));
      if (!entry.dir) b.append(node('small', '', humanSize(entry.size)));
      b.title = entry.path;
      b.onclick = () => (entry.dir ? loadDir(entry.path) : openFile(entry));
      fileList.append(b);
    }
  }

  async function loadDir(path) {
    fileList.replaceChildren(node('p', 'info', 'Wczytuję…'));
    try {
      const data = await invoke('list_dir', { path: path || '' });
      out.listing = data;
      out.dir = data.path;
      pathInput.value = data.path;
      renderList();
    } catch (error) {
      out.listing = null;
      fileList.replaceChildren(node('p', 'info', String(error)));
      preview.replaceChildren();
    }
  }

  // --- Dostawcy ---
  const providersView = page('providersView', 'Dostawcy');
  const provNote = node('p', '');
  const provList = node('div', 'cards');
  const provRefresh = button('Sprawdź dostawców', 'refresh', () => loadProviders(true), 'primary');
  providersView.append(provNote, provRefresh, provList, backButton());

  function renderProviders() {
    const data = out.providers;
    if (!data) return;
    provNote.textContent = 'Domyślny dostawca: ' + (data.default || '—') + '.';
    provList.replaceChildren();
    for (const provider of data.providers || []) {
      const card = node('article');
      const head = node('div', 'tool-head');
      head.append(
        node('strong', '', provider.name),
        node(
          'span',
          'badge ' + (provider.configured ? 'ok' : 'warn'),
          provider.configured ? 'skonfigurowany' : 'brak konfiguracji',
        ),
        node(
          'span',
          'badge ' + (provider.available ? 'ok' : 'off'),
          provider.available ? 'dostępny' : 'niedostępny',
        ),
      );
      card.append(head);
      const facts = [
        ['Model domyślny', provider.defaultModel || '—'],
        ['Modele', (provider.models || []).slice(0, 6).join(', ') || '—'],
        ['Liczba modeli', String((provider.models || []).length)],
      ];
      for (const [label, value] of facts) {
        const row = node('div', 'row', label);
        row.append(node('strong', '', value));
        card.append(row);
      }
      const vision = (provider.capabilities || [])
        .filter((c) => c.supportsVision)
        .map((c) => c.model);
      if (vision.length) card.append(node('p', 'info', 'Wizja: ' + vision.join(', ')));
      if (provider.error) card.append(node('p', 'info', 'Błąd: ' + provider.error));
      provList.append(card);
    }
    if (!(data.providers || []).length) provList.append(node('p', 'info', 'Brak dostawców.'));
  }

  async function loadProviders(force) {
    if (out.providers && !force) {
      renderProviders();
      return;
    }
    provList.replaceChildren(node('p', 'info', 'Sprawdzam dostawców…'));
    try {
      out.providers = await invoke('providers');
      renderProviders();
    } catch (error) {
      provList.replaceChildren(node('p', 'info', String(error)));
    }
  }

  // --- Vault (tylko metadane) ---
  const vaultView = page('vaultView', 'Vault');
  vaultView.append(
    node(
      'p',
      'info',
      'Metadane wpisów vaulta: klucze, odcisk, spójność. Wartości sekretów zostają w terminalu.',
    ),
  );
  const vaultList = node('div', 'cards');
  vaultView.append(vaultList, backButton());

  async function loadVault() {
    vaultList.replaceChildren(node('p', 'info', 'Wczytuję…'));
    try {
      const snapshot = await invoke('system');
      out.system = snapshot;
      const vault = snapshot.vault;
      vaultList.replaceChildren();
      if (!vault || !vault.initialized) {
        vaultList.append(node('p', 'info', 'Vault nie jest zainicjalizowany.'));
        return;
      }
      vaultList.append(
        node('p', 'info', 'Wpisów: ' + vault.count + ' · stan v' + (vault.state_version ?? '?')),
      );
      for (const entry of vault.entries || []) {
        const card = node('article');
        const head = node('div', 'tool-head');
        head.append(
          node('strong', '', entry.key),
          node(
            'span',
            'badge ' + (entry.integrity_ok ? 'ok' : 'off'),
            entry.integrity_ok ? 'spójny' : 'uszkodzony',
          ),
        );
        card.append(head);
        card.append(
          node(
            'small',
            '',
            'odcisk ' + (entry.fingerprint || '—') + ' · ' + (entry.created_at || '—'),
          ),
        );
        vaultList.append(card);
      }
      if (!(vault.entries || []).length) vaultList.append(node('p', 'info', 'Vault jest pusty.'));
    } catch (error) {
      vaultList.replaceChildren(node('p', 'info', String(error)));
    }
  }

  // --- Propozycje zmian (kolejka evolve) ---
  const evolveView = page('evolveView', 'Propozycje zmian');
  evolveView.append(
    node(
      'p',
      'info',
      'Kolejka memphis_self_modify. Zatwierdzenie w terminalu: memphis evolve prepare <id> (z passphrasą).',
    ),
  );
  const evolveList = node('div', 'cards');
  const evolveRefresh = button('Odśwież', 'refresh', loadRequests);
  evolveView.append(evolveRefresh, evolveList, backButton());

  async function loadRequests() {
    evolveList.replaceChildren(node('p', 'info', 'Wczytuję…'));
    try {
      out.requests = await invoke('requests');
      evolveList.replaceChildren();
      if (!out.requests.length) {
        evolveList.append(node('p', 'info', 'Brak propozycji w kolejce.'));
        return;
      }
      for (const request of out.requests) {
        const card = node('article');
        const head = node('div', 'tool-head');
        head.append(
          node('strong', '', request.id),
          node('span', 'badge ' + (request.expired ? 'off' : 'ok'), request.status),
        );
        card.append(head);
        if (request.intent) card.append(node('p', 'info', request.intent));
        card.append(node('small', '', 'pliki: ' + (request.files || []).join(', ')));
        card.append(node('small', '', 'utworzono: ' + request.createdAt));
        card.append(
          button('Kopiuj polecenie', 'copy', () => {
            void navigator.clipboard
              .writeText(request.command)
              .then(() => notify('Skopiowano: ' + request.command))
              .catch(() => notify(request.command));
          }),
        );
        evolveList.append(card);
      }
    } catch (error) {
      evolveList.replaceChildren(node('p', 'info', String(error)));
    }
  }

  // --- Ustawienia ---
  const settingsView = page('settingsView', 'Ustawienia');
  settingsView.append(
    node(
      'p',
      'info',
      'Tytuły i niewysłane szkice zapisują się w lokalnym profilu aplikacji. Aby usunąć szkic, otwórz go i wyczyść pole rozmowy. Nie wpisuj tu haseł ani kluczy.',
    ),
  );
  const tierNote = node('p', '');
  void invoke('permissions')
    .then((p) => {
      if (p.warning) notify('Nie odczytano uprawnień. Obowiązuje Tier 0. Sprawdź ustawienia.');
    })
    .catch(() => {});
  const tierPick = node('div', 'tier-pick');
  const tierBtns = {};
  for (const [tier, label, hint] of [
    [0, 'Tier 0', 'Rozmowa i podstawowe operacje pamięci.'],
    [1, 'Tier 1', 'Operacje dopuszczone do poziomu 1.'],
    [2, 'Tier 2', 'Kod, terminal i pliki zgodnie z polityką silnika.'],
  ]) {
    const b = node('button');
    b.type = 'button';
    b.append(node('strong', '', label), node('small', '', hint));
    b.onclick = () => changeTier(tier);
    tierPick.append(b);
    tierBtns[tier] = b;
  }
  settingsView.append(
    tierNote,
    tierPick,
    node(
      'p',
      'info',
      'Wybór jest zapamiętany w ~/.local/share/memphis-desktop/policy-tier i wraca po restarcie. Działa natychmiast — silnik czyta poziom przy każdej turze i każdym wywołaniu narzędzia.',
    ),
    backButton(),
  );

  function paintPermissions() {
    const tier = out.perms?.tier ?? 0;
    tierNote.textContent =
      'Poziom uprawnień okna: Tier ' + tier + ' (maksymalny: ' + (out.perms?.ceiling ?? 2) + ').';
    if (out.perms?.warning)
      tierNote.textContent += ' Sprawdź zapis ustawień przed ponownym uruchomieniem.';
    for (const [key, b] of Object.entries(tierBtns)) {
      b.classList.toggle('chosen', Number(key) === tier);
    }
  }

  async function loadPermissions() {
    try {
      out.perms = await invoke('permissions');
      paintPermissions();
    } catch (error) {
      tierNote.textContent = String(error);
    }
  }

  async function changeTier(tier) {
    try {
      out.perms = await invoke('set_permissions', { tier });
      paintPermissions();
      notify('Poziom uprawnień: Tier ' + tier);
    } catch (error) {
      await loadPermissions();
      notify(String(error));
    }
  }

  // --- Pamięć: tryb wyszukiwania i filtr łańcucha ---
  const memoryView = $('memoryView');
  const memControls = node('div', 'files-bar');
  const memMode = node('select');
  memMode.setAttribute('aria-label', 'Tryb wyszukiwania');
  for (const [value, label] of [
    ['exact', 'Dokładne'],
    ['semantic', 'Semantyczne'],
  ]) {
    const option = node('option', '', label);
    option.value = value;
    memMode.append(option);
  }
  const memChain = node('input');
  memChain.type = 'text';
  memChain.placeholder = 'Łańcuch (np. journal)';
  memChain.setAttribute('aria-label', 'Filtr łańcucha');
  memControls.append(memMode, memChain);
  memoryView.insertBefore(memControls, $('lookup'));

  let memSearchId = 0;
  $('lookup').onsubmit = async (event) => {
    event.preventDefault();
    const text = $('query').value.trim();
    if (!text) return;
    const gen = ++memSearchId;
    const list = $('matches');
    list.replaceChildren(node('p', '', 'Szukam…'));
    try {
      const hits = await invoke('search', {
        text,
        mode: memMode.value,
        chain: memMode.value === 'exact' ? memChain.value.trim() || null : null,
      });
      if (gen !== memSearchId) return;
      list.replaceChildren();
      if (!hits.length) list.append(node('p', '', 'Brak wyników dla tej frazy.'));
      for (const hit of hits) {
        const card = node('article');
        if (hit.mode === 'semantic') {
          card.append(
            node('small', '', 'semantyczne · ' + Number(hit.score).toFixed(3)),
            node('p', '', hit.preview || ''),
          );
          if (hit.tags && hit.tags.length) card.append(node('small', '', hit.tags.join(' · ')));
        } else {
          card.append(
            node('small', '', hit.chain + '  /  #' + hit.index + '  ·  ' + hit.kind),
            node('strong', '', hit.summary || ''),
          );
          if (hit.snippet && hit.snippet !== hit.summary) card.append(node('p', '', hit.snippet));
        }
        mission.pin(card, hit);
        list.append(card);
      }
    } catch (error) {
      if (gen === memSearchId) list.replaceChildren(node('p', '', String(error)));
    }
  };

  // --- skróty ---
  $('help').onclick = () => {
    const box = dialog('Skróty klawiaturowe');
    for (const [key, label] of [
      ['Ctrl N', 'Nowa rozmowa'],
      ['Ctrl K', 'Szukaj rozmowy'],
      ['Ctrl M', 'Pamięć'],
      ['Ctrl B', 'Panel boczny'],
      ['Ctrl /', 'Skróty klawiaturowe'],
      ['Ctrl P', 'Centrum funkcji'],
      ['Alt A', 'Agora'],
      ['Alt W', 'Agora Worker'],
      ['Alt S', 'Stan i zadania'],
      ['Alt R', 'Odzyskiwanie rozmów'],
      ['Alt T', 'Narzędzia'],
      ['Alt E', 'Terminal'],
      ['Alt F', 'Pliki i media'],
      ['Alt P', 'Dostawcy'],
      ['Alt V', 'Vault'],
      ['Alt O', 'Propozycje zmian'],
      ['Alt U', 'Ustawienia'],
      ['Enter', 'Wyślij'],
      ['Shift Enter', 'Nowa linia'],
      ['Esc', 'Zamknij panel lub zatrzymaj odpowiedź'],
    ]) {
      const row = node('div', 'row shortcut', label);
      row.append(node('kbd', '', key));
      box.append(row);
    }
  };

  // Single router for the chat, panels and feature directory.
  const workspace = createWorkspace(page, backButton, openTool);
  mission.mount(page, backButton, async (path) => {
    const dir = path.slice(0, path.lastIndexOf('/')) || '/';
    const listing = await invoke('list_dir', { path: dir });
    const entry = listing.entries.find((e) => e.path === path && !e.dir && !e.hidden);
    if (!entry) throw Error('Plik jest niedostępny. Sprawdź jego lokalizację.');
    out.listing = listing;
    out.dir = listing.path;
    pathInput.value = listing.path;
    renderList();
    show('files');
    await openFile(entry);
  });
  sidebar.center.onclick = () => workspace.find('', 'views');
  const views = Object.keys(desktopViews);
  const loadView = {
    mission: mission.load,
    tools: loadTools,
    providers: () => loadProviders(false),
    vault: loadVault,
    evolve: loadRequests,
    settings: loadPermissions,
    center: workspace.loadCenter,
    operations: workspace.loadOperations,
    recovery: workspace.loadRecovery,
    terminal: () => termInput.focus(),
    files: () => !out.listing && loadDir(out.dir || '~'),
    memory: () => $('query').focus(),
    chat: () => $('prompt').focus(),
  };
  window.show = (target) => {
    if (!views.includes(target)) return;
    if (target !== 'chat' && target !== state.view) $(target + 'View').scrollTop = 0;
    state.view = target;
    mission.current();
    for (const key of views) {
      const el = key === 'chat' ? $('chat') : $(key + 'View');
      el.hidden = key !== target;
    }
    $('heading').textContent = target === 'chat' ? title(state.session) : desktopViews[target][0];
    for (const [key, b] of Object.entries({
      ...sidebar,
      chat: $('home'),
      memory: $('memory'),
      engine: $('engine'),
    })) {
      b.classList.toggle('active', target === key);
      if (target === key) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    recent();
    void loadView[target]?.();
  };
  $('refresh').onclick = () => {
    void refresh();
    if (state.view === 'providers') void loadProviders(true);
    else if (state.view === 'files') void loadDir(out.dir || '~');
    else if (!['chat', 'memory', 'terminal'].includes(state.view)) void loadView[state.view]?.();
  };
  $('home').setAttribute('aria-current', 'page');
  $('home').classList.add('active');
  $('engineView').insertBefore(
    button('Stan i zadania', 'activity', () => show('operations'), 'module-switch'),
    $('engineView').querySelector('.back'),
  );
  const actions = node('div', 'quick-actions');
  for (const [label, tool] of [
    ['Wpis do dziennika', 'journal'],
    ['Decyzja', 'decide'],
    ['Zdarzenia', 'case_query'],
    ['Profil', 'soul_read'],
  ]) {
    actions.append(button(label, null, () => openTool('memphis_' + tool)));
  }
  memoryView.insertBefore(actions, memControls);
  memMode.onchange = () => {
    memChain.hidden = memMode.value === 'semantic';
  };
  const settingsLinks = node('div', 'quick-actions');
  for (const target of ['providers', 'vault', 'evolve', 'engine']) {
    settingsLinks.append(
      button(desktopViews[target][0], desktopViews[target][1], () => show(target)),
    );
  }
  settingsView.insertBefore(settingsLinks, settingsView.querySelector('.back'));

  document.addEventListener('keydown', (event) => {
    if (modal.open) return;
    if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'p') {
      event.preventDefault();
      workspace.find('', 'views');
      return;
    }
    if (!event.altKey || event.ctrlKey || event.shiftKey) return;
    const map = {
      d: 'mission',
      a: 'agora',
      w: 'worker',
      s: 'operations',
      r: 'recovery',
      t: 'tools',
      e: 'terminal',
      f: 'files',
      p: 'providers',
      v: 'vault',
      o: 'evolve',
      u: 'settings',
    };
    const target = map[event.key.toLowerCase()];
    if (target) {
      event.preventDefault();
      show(target);
    }
  });

  modal.addEventListener('close', () => modal.classList.remove('wide'));
})();
