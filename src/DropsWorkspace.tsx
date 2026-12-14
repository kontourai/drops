import { useApiBase, useSendToChat, useToast } from '@kontourai/station-sdk';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Drop } from '../packages/core/src/types.js';
import { AddDrop } from './AddDrop.js';
import { AGENT, type DropBrief, type DropsApi, stationApi } from './api.js';
import { countdown, KIND_LABEL, NEXT_STATE, PHASES, phaseIndex, stockLabel, whenLabel } from './view.js';

const STATE_LABEL = { ready: 'Ready', check: 'Check', later: 'Later', unknown: 'To do' } as const;

export function DropsWorkspace({ api: injected, now: nowFn = Date.now }: { api?: DropsApi; now?: () => number }) {
  const { apiBase } = useApiBase();
  const api = useMemo(() => injected ?? stationApi(apiBase), [injected, apiBase]);
  const sendToChat = useSendToChat(AGENT);
  const { showToast } = useToast();
  const [drops, setDrops] = useState<DropBrief[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Drop | null>(null);
  const [adding, setAdding] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [checking, setChecking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [schedule, setSchedule] = useState<Awaited<ReturnType<NonNullable<DropsApi['scheduled']>>> | null>(null);
  const [ask, setAsk] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(nowFn());

  const latest = useRef(0);
  const refresh = useCallback(async (focus?: string) => {
    const request = ++latest.current;
    try {
      const list = await api.list();
      if (request !== latest.current) return;
      setDrops(list);
      setError(null);
      setSelected((current) => focus ?? (current && list.some((d) => d.id === current) ? current : (list[0]?.id ?? null)));
    } catch (e) {
      if (request === latest.current) setError((e as Error).message);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    // Only read the local store. The scheduler owns retailer checks.
    const update = () => { if (!document.hidden) void refresh(); };
    const timer = setInterval(update, 30_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      latest.current++;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [refresh]);

  useEffect(() => {
    if (!selected) return setDetail(null);
    let live = true;
    setDetail((current) => current?.id === selected ? current : null);
    api.scheduled?.(selected).then(
      (value) => { if (live) setSchedule(value); },
      () => { if (live) setSchedule(null); },
    );
    api.get(selected).then((d) => {
      if (live) setDetail(d);
    }, (e) => {
      if (live) setError(e.message);
    });
    return () => {
      live = false;
    };
  }, [api, selected, drops]);

  useEffect(() => {
    const timer = setInterval(() => setNow(nowFn()), 1000);
    return () => clearInterval(timer);
  }, [nowFn]);

  useEffect(() => {
    setSchedule(null);
    setConfirmId(null);
  }, [selected]);

  function askAgent(event: FormEvent) {
    event.preventDefault();
    const text = ask.trim();
    if (!text) return;
    sendToChat(`Set up a drop: ${text}`);
    setAsk('');
  }

  async function act(fn: () => Promise<unknown>, done?: string) {
    try {
      await fn();
      if (done) showToast({ message: done, type: 'success' });
      await refresh();
    } catch (e) {
      showToast({ message: (e as Error).message, type: 'error' });
    }
  }

  const msUntil = detail?.opensAt ? Date.parse(detail.opensAt) - now : null;
  const check = detail?.lastCheck;
  const unconfirmed = detail?.kind === 'restock' && detail.status === 'live' && (check?.error || !check?.available);
  const phase = detail && !unconfirmed ? phaseIndex(detail.status, msUntil) : 0;
  const stock = !check ? 'Not checked' : check.error ? 'Check failed' : stockLabel(check.available);

  const ready = detail?.readiness.filter((r) => r.state === 'ready').length ?? 0;
  const planned = detail?.triggers.filter((t) => t.atMs > now) ?? [];
  const complete = schedule && schedule.confirmed === schedule.total;

  return (
    <main className="drops">
      {!adding && (
        <header className="drops-head">
          <h1 className="drops-sr">Drops</h1>
          <strong className="drops-mobile-title">Release tracker</strong>
          <form className="drops-ask" onSubmit={askAgent}>
            <label className="drops-sr" htmlFor="drops-ask">Describe a drop for the agent</label>
            <input id="drops-ask" placeholder="Describe a drop…" value={ask} onChange={(e) => setAsk(e.target.value)} />
            <button type="submit" className="drops-ghost" disabled={!ask.trim()}>Set up with agent</button>
          </form>
          <button type="button" className="drops-ghost drops-refresh" title="Refresh saved drops" aria-label="Refresh" onClick={() => void refresh()}>
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 5v6h-6M4 19v-6h6M5 8a8 8 0 0 1 14.6 2M19 16a8 8 0 0 1-14.6-2" />
            </svg>
          </button>
          <button type="button" className="drops-primary drops-add-button" onClick={() => setAdding(true)}><span aria-hidden="true">＋</span>Add drop</button>
        </header>
      )}

      {adding && (
        <AddDrop
          api={api}
          onClose={() => setAdding(false)}
          onAskAgent={(url) => {
            setAdding(false);
            sendToChat(`Set up a drop: ${url}. The store refuses server reads, so read it in the Station browser.`);
          }}
          onSaved={(id) => {
            void refresh(id);
          }}
        />
      )}
      {error && <p className="drops-error" role="alert">{error}</p>}

      {!error && drops !== null && drops.length === 0 && !adding && (
        <section className="drops-empty">
          <strong>Nothing to watch yet.</strong>
          <span>Paste a product page with Add drop, or describe it to the agent.</span>
        </section>
      )}

      {!adding && !error && (!drops || (selected && !detail)) && <p role="status" className="drops-muted">Loading drops…</p>}
      {!adding && detail && (
        <div className="drops-grid">
          <section className="drops-card drops-hero" aria-labelledby="hero-h">
            <div className="drops-row">
              <div>
                <span className="drops-kicker">{detail.retailer} · {detail.kind === 'timed-queue' && !detail.queueSystem ? 'Timed release' : KIND_LABEL[detail.kind]}</span>
                <h2 id="hero-h">{detail.name}</h2>
                <span className="drops-muted">{whenLabel(detail.opensAt, detail.timeZone)}</span>
                {detail.kind !== 'restock' && check && !check.error && (
                  <div className="drops-muted">{stock} · checked {new Date(check.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</div>
                )}
              </div>
              <div className="drops-clock">
                <span className="drops-kicker">{detail.kind === 'restock' ? 'Availability' : msUntil && msUntil > 0 ? 'Opens in' : 'Release'}</span>
                <div className="drops-count" aria-live="off">{detail.kind === 'restock' ? stock : countdown(msUntil)}</div>
              </div>
            </div>
            {check?.error && <p className="drops-error">{check.error}</p>}
            <ol className="drops-phases" aria-label="Progress">
              {PHASES.map((label, i) => (
                <li key={label} className={i < phase ? 'past' : i === phase ? 'now' : ''} aria-current={i === phase ? 'step' : undefined}>
                  <span />
                  {label}
                </li>
              ))}
            </ol>
            <div className="drops-actions">
              {!detail.checkout && <a className="drops-primary" href={detail.url} target="_blank" rel="noreferrer noopener">Open product page</a>}
              {detail.checkout && (
                <a className="drops-primary" href={detail.checkout.url} target="_blank" rel="noreferrer noopener">
                  {detail.checkout.lands === 'product' ? 'Open product page' : detail.checkout.lands === 'checkout' ? 'Open checkout' : 'Open filled cart'}
                </a>
              )}
              {detail.checkout && detail.checkout.lands !== 'product' && (
                <a className="drops-ghost" href={detail.url} target="_blank" rel="noreferrer noopener">Product page</a>
              )}
              <button type="button" className="drops-ghost" disabled={checking || removing} onClick={() => {
                setChecking(true);
                void act(async () => {
                  const result = await api.check(detail.id);
                  if ('blocked' in result) {
                    showToast({ message: `${result.message} Use Watch with agent to read the page in your browser.`, type: 'warning' });
                    return;
                  }
                  const { changes } = result;
                  showToast({ message: changes.length ? changes.map((c) => c.note).join(' ') : 'No change.', type: 'info' });
                }).finally(() => setChecking(false));
              }}>{checking ? 'Checking…' : 'Check now'}</button>
              <button type="button" className="drops-ghost" onClick={() => sendToChat(`Watch drop ${detail.id} now. Product page: ${detail.url}. If Drops tools are unavailable, tell me to use Check now in the pane.`)}>Watch with agent</button>
              <button type="button" className="drops-quiet drops-danger" disabled={checking || scheduling || removing}
                aria-expanded={confirmId === detail.id} onClick={() => setConfirmId(confirmId === detail.id ? null : detail.id)}>Remove drop</button>
            </div>
            {confirmId === detail.id && (
              <div className="drops-confirm" role="group" aria-label="Confirm removal">
                <span>Remove {detail.name} and its matching scheduled steps? Edited steps stay in Automations.</span>
                <button type="button" className="drops-ghost" disabled={removing} onClick={() => setConfirmId(null)}>Cancel</button>
                <button type="button" className="drops-ghost drops-danger" disabled={checking || scheduling || removing} onClick={() => {
                  setRemoving(true);
                  void act(() => api.remove(detail.id), 'Drop removed. Check Automations for any edited steps.').finally(() => setRemoving(false));
                }}>Remove drop and matching steps</button>
              </div>
            )}
          </section>

          <section className="drops-card" aria-labelledby="ready-h">
            <div className="drops-row">
              <h2 id="ready-h">Readiness</h2>
              <span className="drops-muted">{ready} of {detail.readiness.length} ready</span>
            </div>
            <progress className="drops-meter" aria-label="Items ready" value={ready} max={detail.readiness.length || 1} />
            <ul className="drops-ready">
              {detail.readiness.map((r) => (
                <li key={r.id}>
                  <span>{r.label}</span>
                  <button
                    type="button"
                    className={`drops-state drops-state-${r.state}`}
                    aria-label={`${r.label}: ${STATE_LABEL[r.state]}. Change`}
                    onClick={() => act(() => api.readiness(detail.id, r.id, NEXT_STATE[r.state]))}
                  >
                    {STATE_LABEL[r.state]}
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="drops-card" aria-labelledby="time-h">
            <div className="drops-row">
              <h2 id="time-h">Timeline</h2>
              <span className="drops-muted">{schedule ? schedule.total ? `${schedule.confirmed} of ${schedule.total} scheduled` : 'No upcoming steps' : 'Schedule unverified'}</span>
            </div>
            <ol className="drops-timeline">
              {[...planned.map((t) => ({ at: new Date(t.atMs).toISOString(), note: t.summary, future: true })), ...detail.timeline.map((e) => ({ at: e.at, note: e.note, future: false }))]
                .sort((a, b) => a.at.localeCompare(b.at))
                .slice(-8)
                .map((e, i) => (
                  <li key={`${e.at}-${i}`} className={e.future ? 'future' : ''}>
                    <time dateTime={e.at}>{new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(Date.parse(e.at))}</time>
                    <span>{e.future && <span className="drops-sr">Planned step. </span>}{e.note}</span>
                  </li>
                ))}
            </ol>
            {schedule?.external && (
              <span className="drops-muted">Reminders run in agent chats. If the agent can’t check stock, use Check now.</span>
            )}
            {!complete && (<button type="button" className="drops-ghost" disabled={scheduling || removing} onClick={() => act(async () => {
                setScheduling(true);
                try {
                  const { jobs } = await api.plan(detail.id);
                  const count = jobs.length ? await api.schedule(jobs) : 0;
                  showToast({ message: count ? `${count} scheduled steps confirmed.` : 'No upcoming steps.', type: 'info' });
                } finally {
                  setScheduling(false);
                }
              })}>{scheduling ? 'Scheduling…' : 'Schedule missing steps'}</button>)}
          </section>
        </div>
      )}

      {!adding && drops && drops.length > 1 && (
        <section aria-labelledby="list-h">
          <h2 id="list-h" className="drops-sub">Saved drops</h2>
          <ul className="drops-list">
            {drops.map((d) => (
              <li key={d.id}>
                <button type="button" aria-pressed={d.id === selected} onClick={() => setSelected(d.id)}>
                  <strong>{d.name}</strong>
                  <span>{d.opensAt ? countdown(Date.parse(d.opensAt) - now) : stockLabel(d.available)}</span>
                  <small>{d.retailer} · ready {d.ready}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
