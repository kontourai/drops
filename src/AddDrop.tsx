import { type FormEvent, useState } from 'react';
import type { BlockedRead, InspectReport } from '../packages/core/src/inspect.js';
import type { Drop, DropKind } from '../packages/core/src/types.js';
import { PlanFields, reminders } from './WatchPlan.js';
import type { DropsApi, Preferences } from './api.js';
import { KIND_LABEL, money, whenLabel } from './view.js';

const ZONES = [
  ['', 'Page decides'],
  ['America/New_York', 'Eastern (ET)'],
  ['America/Chicago', 'Central (CT)'],
  ['America/Denver', 'Mountain (MT)'],
  ['America/Los_Angeles', 'Pacific (PT)'],
  ['Europe/London', 'London'],
  ['Europe/Paris', 'Central Europe'],
  ['Asia/Tokyo', 'Tokyo'],
  ['Australia/Sydney', 'Sydney'],
] as const;

type Step = { at: 'url' } | { at: 'blocked'; blocked: BlockedRead } | { at: 'pick'; report: InspectReport } | { at: 'saved'; id: string; name: string } | { at: 'done'; name: string; scheduled: number; total: number };

/** Shopify (and others) put the chosen variant in the link: `?variant=<id>`. */
function variantInLink(link: string, product: string): string | null {
  try {
    const size = new URL(link);
    const page = new URL(product);
    if (size.origin !== page.origin || size.pathname !== page.pathname) return null;
    const id = size.searchParams.get('variant');
    return id && /^\d{1,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function AddDrop({ api, onClose, onSaved, onAskAgent }: { api: DropsApi; onClose: () => void; onSaved: (id: string) => void; onAskAgent: (url: string) => void }) {
  const [step, setStep] = useState<Step>({ at: 'url' });
  const [url, setUrl] = useState('');
  const [zone, setZone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [variant, setVariant] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [time, setTime] = useState<string>('');
  const [customTime, setCustomTime] = useState('');
  const [kind, setKind] = useState<DropKind>('timed-queue');
  const [testAfterSave, setTestAfterSave] = useState(false);
  const [preferences, setPreferences] = useState<Preferences>({ reminders, alerts: true });
  const [lead, setLead] = useState(10);
  const [sizeLink, setSizeLink] = useState('');

  /** A blocked read knows nothing about how it sells; a set time is the common case. */
  function pick(report: InspectReport, guessed = true) {
    const k = guessed ? report.kindGuess : 'timed-queue';
    setKind(k);
    setSizeLink('');
    setQuantity(1);
    setCustomTime('');
    setVariant(report.selectedVariantId ?? report.product.variants[0]?.id ?? null);
    setTime(report.times[0]?.at ?? 'custom');
    setStep({ at: 'pick', report });
  }

  async function lookUp(manual: boolean) {
    setBusy(true);
    setError(null);
    try {
      if (!URL.canParse(url.trim()) || !/^https?:$/i.test(new URL(url.trim()).protocol)) throw new Error('Enter an HTTP or HTTPS product link.');
      const result = await api.inspect(url.trim(), zone || undefined, manual);
      if ('blocked' in result) setStep({ at: 'blocked', blocked: result });
      else pick(result, !manual);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function schedule(id: string, name: string, saved?: Drop) {
    setBusy(true);
    setError(null);
    try {
      const { jobs } = await api.plan(id);
      const scheduled = jobs.length ? await api.schedule(jobs, saved ?? await api.get(id)) : 0;
      setStep({ at: 'done', name, scheduled, total: jobs.length });
      if (testAfterSave && api.rehearse) {
        try {
          await api.rehearse(id);
        } catch (e) {
          setError(`Schedule saved. Check rehearsal status in Watch checks. ${(e as Error).message}`);
        }
      }
    } catch (e) {
      setStep({ at: 'saved', id, name });
      setError(`Scheduling failed. ${(e as Error).message}`);
    } finally {
      onSaved(id);
      setBusy(false);
    }
  }

  async function save(report: InspectReport) {
    setBusy(true);
    setError(null);
    try {
      const opensAt = kind === 'restock' ? undefined : time === 'custom' ? customTime || undefined : time || undefined;
      if (kind !== 'restock' && !opensAt) throw new Error('Pick or enter when it opens.');
      if (sizeLink && !variant) throw new Error('Paste a link for this product with a variant id, or clear the size link.');
      const productUrl = new URL(report.finalUrl);
      if (variant && (report.platform.value === 'shopify' || (sizeLink && /\/products\//.test(productUrl.pathname)))) {
        productUrl.searchParams.set('variant', variant);
      }
      const { drop } = await api.add({
        ...preferences,
        reminders: kind === 'restock' ? undefined : preferences.reminders,
        url: productUrl.href,
        kind,
        name: report.product.name || new URL(report.finalUrl).hostname,
        ...(opensAt ? { opensAt } : {}),
        // A typed time is wall time in the chosen zone, or the viewer's own.
        ...(opensAt && time === 'custom' ? { timeZone: zone || Intl.DateTimeFormat().resolvedOptions().timeZone } : {}),
        ...(opensAt && time !== 'custom' && report.times.find((t) => t.at === time)?.timeZone ? { timeZone: report.times.find((t) => t.at === time)!.timeZone! } : {}),
        leadMinutes: lead,
        items: variant ? [{ variantId: variant, quantity }] : [],
        // A `?variant=` link on a /products/ page is Shopify's convention.
        platform: report.platform.value === 'unknown' && sizeLink && variant && /\/products\//.test(report.finalUrl) ? 'shopify' : report.platform.value,
        ...(report.queueSystem ? { queueSystem: report.queueSystem.value } : {}),
      });
      await schedule(drop.id, drop.name, drop);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="drops-card drops-add" aria-labelledby="add-h">
      <div className="drops-row">
        <h2 id="add-h">Add a drop</h2>
        <button type="button" className="drops-ghost" disabled={busy} onClick={onClose}>Close</button>
      </div>

      {step.at === 'url' && (
        <form className="drops-url" onSubmit={(event: FormEvent) => { event.preventDefault(); void lookUp(false); }}>
          <label className="drops-field drops-grow">
            Product or release page
            <input type="url" required placeholder="https://store.example/products/…" value={url} onChange={(e) => setUrl(e.target.value)} />
          </label>
          <label className="drops-field">
            Times are in
            <select value={zone} onChange={(e) => setZone(e.target.value)}>
              {ZONES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button type="submit" className="drops-primary" disabled={busy}>{busy ? 'Reading…' : 'Look up'}</button>
          <button type="button" className="drops-ghost" disabled={busy} onClick={() => lookUp(true)}>Enter details manually</button>
        </form>
      )}

      {step.at === 'blocked' && (
        <div className="drops-blocked">
          <p><strong>This store only shows its pages to a browser.</strong> Read it in yours:</p>
          <div className="drops-choices">
            <button type="button" className="drops-choice" onClick={() => onAskAgent(url.trim())}>
              <strong>Let the agent read it</strong>
              <small>Opens it in the Browser pane, finds the time and your size</small>
            </button>
            <button type="button" className="drops-choice" onClick={() => pick(step.blocked.partial, false)}>
              <strong>Fill it in myself</strong>
              <small>Pick your size on the store page, then paste that link</small>
            </button>
          </div>
          <button type="button" className="drops-ghost" disabled={busy} onClick={() => { setError(null); setStep({ at: 'url' }); }}>Back</button>
        </div>
      )}

      {step.at === 'pick' && (
        <div className="drops-pick">
          <div>
            <div className="drops-kicker">{new URL(step.report.finalUrl).hostname}</div>
            <strong>{step.report.product.name ?? step.report.title ?? step.report.finalUrl}</strong>
            <div className="drops-chips">
              <span className="drops-chip">{step.report.platform.value === 'unknown' ? 'Store: unknown' : step.report.platform.value}</span>
              {step.report.queueSystem && <span className="drops-chip drops-chip-blue">Waiting room: {step.report.queueSystem.value}</span>}
              <span className="drops-chip">{step.report.pageState.replace('-', ' ')}</span>
            </div>
          </div>

          <fieldset>
            <legend>How it sells</legend>
            <div className="drops-segment">
              {(Object.keys(KIND_LABEL) as DropKind[]).map((k) => (
                <label key={k} className={kind === k ? 'on' : ''}>
                  <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} />
                  {KIND_LABEL[k]}
                </label>
              ))}
            </div>
          </fieldset>

          {step.report.product.variants.length <= 1 && (step.report.platform.value === 'shopify' || /\/products\//.test(step.report.finalUrl)) && (
            <label className="drops-field">
              Store link with your size picked
              <input
                aria-label="Store link with your size picked"
                type="url"
                placeholder="…/products/…?variant=…"
                value={sizeLink}
                onChange={(e) => {
                  setSizeLink(e.target.value);
                  setVariant(e.target.value ? variantInLink(e.target.value, step.report.finalUrl) : step.report.selectedVariantId);
                }}
              />
              <small className={variant ? 'drops-ok' : 'drops-muted'}>{variant ? `Variant ${variant} · cart link ready` : 'Pick your size on the store page, then copy its address'}</small>
            </label>
          )}

          {step.report.product.variants.length > 1 && (
            <fieldset>
              <legend>What to buy</legend>
              <div className="drops-variants">
                {step.report.product.variants.map((v) => (
                  <label key={v.id} className={`${variant === v.id ? 'on' : ''} ${v.available === false ? 'out' : ''}`}>
                    <input type="radio" name="variant" checked={variant === v.id} onChange={() => setVariant(v.id)} />
                    <span>{v.title}</span>
                    <small>{money(v.priceMinor, step.report.product.currency) ?? ''}{v.available === false ? ' · not yet' : ''}</small>
                  </label>
                ))}
              </div>
              <label className="drops-field drops-qty">
                Quantity
                <input type="number" min={1} max={10} value={quantity} onChange={(e) => setQuantity(Math.max(1, Math.min(10, Number(e.target.value) || 1)))} />
              </label>
            </fieldset>
          )}

          {kind !== 'restock' && (
            <fieldset>
              <legend>When it opens</legend>
              <div className="drops-times">
                {step.report.times.map((t) => (
                  <label key={t.at} className={time === t.at ? 'on' : ''}>
                    <input type="radio" name="time" checked={time === t.at} onChange={() => setTime(t.at)} />
                    <span>{whenLabel(t.at, t.timeZone)}</span>
                    <small>“{t.evidence.excerpt}”</small>
                  </label>
                ))}
                <label className={time === 'custom' ? 'on' : ''}>
                  <input type="radio" name="time" checked={time === 'custom'} onChange={() => setTime('custom')} />
                  <span>Enter it</span>
                  <input type="datetime-local" aria-label="Open time" value={customTime} onFocus={() => setTime('custom')} onChange={(e) => setCustomTime(e.target.value)} />
                </label>
              </div>
              <label className="drops-field drops-qty">
                Open the page
                <select value={lead} onChange={(e) => setLead(Number(e.target.value))}>
                  {[5, 10, 15, 20].map((m) => <option key={m} value={m}>{m} min early</option>)}
                </select>
              </label>
            </fieldset>
          )}

          <PlanFields value={preferences} change={setPreferences} timed={kind !== 'restock'} lead={lead}/>
          {api.rehearse && <label className="drops-plan-test">
            <input type="checkbox" checked={testAfterSave} onChange={e => setTestAfterSave(e.target.checked)} />
            Run a rehearsal after saving. This uses one agent turn, reads the store and sends a test alert.
          </label>}
          {step.report.notes.length > 0 && <p className="drops-muted">{step.report.notes.join(' ')}</p>}
          <div className="drops-row">
            <button type="button" className="drops-ghost" disabled={busy} onClick={() => { setError(null); setStep({ at: 'url' }); }}>Back</button>
            <button type="button" className="drops-primary" disabled={busy || (kind !== 'restock' && !preferences.reminders?.length)} onClick={() => save(step.report)}>{busy ? 'Saving…' : 'Save and schedule'}</button>
          </div>
        </div>
      )}

      {step.at === 'saved' && (
        <div className="drops-done">
          <strong>{step.name} was saved.</strong>
          <button type="button" className="drops-primary" disabled={busy} onClick={() => schedule(step.id, step.name)}>Retry scheduling</button>
        </div>
      )}

      {step.at === 'done' && (
        <div className="drops-done" role="status">
          <strong>{step.name} {step.total ? 'is set.' : 'was saved.'}</strong>
          <span>{step.total === 0 ? 'No upcoming steps. Check the opening time and choose future reminders in Edit plan.' : `${step.scheduled} of ${step.total} steps scheduled.`}</span>
          <button type="button" className="drops-primary" disabled={busy} onClick={onClose}>{busy ? 'Starting rehearsal…' : 'Done'}</button>
        </div>
      )}

      {error && <p className="drops-error" role="alert">{error}</p>}
    </section>
  );
}
