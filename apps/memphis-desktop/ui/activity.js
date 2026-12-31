/* global $, node, icon, performance, setInterval, clearInterval */
/* exported turnActivity */
'use strict';

// One panel per turn. Never render provider IDs, arguments or tool output.
function turnActivity() {
  const panel = node('details', 'turn-activity');
  panel.open = true;
  const title = node('summary');
  const phase = node('span', 'turn-phase');
  const count = node('span', 'turn-count');
  const time = node('time');
  const steps = node('ol');
  title.append(icon('activity'), phase, count, time);
  panel.append(title, steps);
  const started = performance.now();
  const elapsed = () => Math.floor((performance.now() - started) / 1000);
  const tick = () => {
    time.textContent = elapsed() + ' s';
  };
  tick();
  const timer = setInterval(tick, 1000);
  const pending = new Map();
  let actions = 0,
    failed = 0,
    partial = false,
    closed = false,
    analysisAt = null;
  function show(label) {
    if (phase.textContent === label) return;
    phase.textContent = label;
    $('progress').textContent = label;
  }
  function line(label, status, tone) {
    const row = node('li');
    const badge = node('span');
    const duration = node('time');
    row.append(node('span', 'turn-label', label), badge, duration);
    steps.append(row);
    const set = (text, kind, ms) => {
      row.dataset.state = kind;
      badge.textContent = text;
      if (Number.isFinite(ms))
        duration.textContent = ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s';
    };
    set(status, tone);
    return set;
  }
  function finishAnalysis(complete) {
    if (!analysisAt) return;
    analysisAt.set(
      complete ? 'Zakończono' : 'Przerwano',
      'model',
      Math.round(performance.now() - analysisAt.at),
    );
    analysisAt = null;
  }
  show('Przygotowanie');
  return {
    panel,
    update(e) {
      if (closed) return;
      if (e.phase === 'thinking') {
        if (!analysisAt)
          analysisAt = { at: performance.now(), set: line('Analiza modelu', 'W toku', 'model') };
        show('Model analizuje');
        return;
      }
      finishAnalysis(true);
      if (e.phase === 'start') {
        if (pending.has(e.call)) return;
        const name = e.tool.replace(/^memphis_/, '').replaceAll('_', ' ');
        const label = name + (e.detail ? ' · ' + e.detail : '');
        pending.set(e.call, line(label, 'W toku', 'running'));
        count.textContent = 'Akcje ' + ++actions;
        show('Narzędzie · ' + label);
      } else if (e.phase === 'end') {
        const set = pending.get(e.call);
        if (!set) return;
        if (e.failed) failed++;
        set(e.failed ? 'Błąd' : 'Wykonano', e.failed ? 'failed' : 'done', e.ms);
        pending.delete(e.call);
        show(e.failed ? 'Błąd narzędzia' : 'Odebrano wynik');
      } else if (e.phase === 'waiting') show('Czekam na model');
      else if (e.phase === 'partial') partial = true;
      else if (e.text) show('Pisanie odpowiedzi');
    },
    finish(success) {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      tick();
      finishAnalysis(success);
      for (const set of pending.values()) set('Wynik nieznany', 'unknown');
      const attention = pending.size || failed || partial || !success;
      phase.textContent = pending.size
        ? 'Sprawdź wynik akcji'
        : !success
          ? 'Przerwano turę'
          : partial
            ? 'Niepełna odpowiedź'
            : failed
              ? 'Błędy narzędzi · ' + failed
              : 'Przebieg odpowiedzi';
      panel.dataset.result = attention ? 'review' : 'done';
      if (!attention) panel.open = false;
      if (!steps.childElementCount) {
        if (success && !partial) panel.remove();
        else line('Odpowiedź', partial ? 'Niepełna' : 'Brak potwierdzenia', 'unknown');
      }
    },
  };
}
