import { useState } from 'react';
import type { Drop, Reminder, Wallet } from '../packages/core/src/types.js';
import type { Preferences, ScheduleReport } from './api.js';
import { stockLabel, whenLabel } from './view.js';

export const reminders: Reminder[] = ['remind', 'preflight', 'open-session', 'confirm-queue'];
const wallets: Wallet[] = ['Store checkout', 'Shop Pay', 'Apple Pay', 'Google Pay', 'PayPal', 'Other wallet'];

export function PlanFields({
  value,
  change,
  timed,
  lead,
}: {
  value: Preferences;
  change: (value: Preferences) => void;
  timed: boolean;
  lead: number;
}) {
  const selected = value.reminders ?? reminders;
  const labels = [
    '1 day before · Check details',
    `${Math.max(30, lead + 5)} minutes before · Get ready`,
    `${lead} minutes before · Open the page`,
    'At release · Check availability or queue',
  ];
  return (
    <div className="drops-plan">
      {timed && (
        <fieldset>
          <legend>Reminders</legend>
          {reminders.map((step, i) => (
            <label key={step}>
              <input
                type="checkbox"
                checked={selected.includes(step)}
                onChange={(event) =>
                  change({
                    ...value,
                    reminders: event.target.checked ? [...selected, step] : selected.filter((s) => s !== step),
                  })
                }
              />
              {labels[i]}
            </label>
          ))}
          {!selected.length && <small role="alert">Select at least one reminder.</small>}
        </fieldset>
      )}
      {timed && (
        <>
          <label>
            <input
              type="checkbox"
              checked={value.alerts ?? false}
              onChange={(e) => change({ ...value, alerts: e.target.checked })}
            />
            Send named Station alerts
          </label>
          <small>
            Product names can appear on devices that receive Station notifications. Alerts run independently of the agent.
          </small>
        </>
      )}
      <label className="drops-field">
        Preferred checkout
        <select value={value.wallet ?? wallets[0]} onChange={(e) => change({ ...value, wallet: e.target.value as Wallet })}>
          {wallets.map((w) => (
            <option key={w}>{w}</option>
          ))}
        </select>
        <small>
          Use this option if the store offers it. You approve payment at the store. Drops never handles card details.
        </small>
      </label>
      <label>
        <input
          type="checkbox"
          checked={value.maintain ?? false}
          onChange={(e) => change({ ...value, maintain: e.target.checked })}
        />
        Maintain this watch
      </label>
      <small>
        Restore missing steps while Drops is open. Keep paused or edited steps for review.{' '}
        {timed && 'Also check for changes 7 and 3 days before release. Each check uses an agent turn.'}
      </small>
    </div>
  );
}

export function WatchPlan({
  drop,
  report,
  busy,
  now,
  onSave,
  onTest,
  onAck,
  onReview,
}: {
  drop: Drop;
  report: ScheduleReport | null;
  busy: boolean;
  now: number;
  onSave: (p: Preferences) => Promise<boolean>;
  onTest: () => void;
  onAck: (token: string) => void;
  onReview: () => void;
}) {
  const [edit, setEdit] = useState<Preferences | null>(null);
  const [confirm, setConfirm] = useState(false);
  const probe = drop.rehearsal;
  const result = probe?.result;
  const verified = report?.probe === 'verified' && result;
  const stale = result && now - Date.parse(result.at) > 86400000;
  const pending = report?.probe === 'waiting' && probe && now < probe.started + 300000;
  const timed = drop.kind !== 'restock' && !!drop.opensAt;
  const observed =
    result && (!drop.lastCheck || result.at > drop.lastCheck.at)
      ? result.opensAt
      : drop.lastCheck?.error
        ? null
        : drop.lastCheck?.opensAt;
  const changed = timed && observed && observed !== drop.opensAt && Date.parse(observed) > now;
  const ended = timed && Date.parse(drop.opensAt!) <= now;
  const active = report?.activeTimes;
  const checks = [
    ['Scheduler', report?.healthy === undefined ? 'Unverified' : report.healthy ? 'Running' : 'Needs attention'],
    [
      'Tool permissions',
      report?.permissions === undefined ? 'Unverified' : report.permissions ? 'Approved' : 'Approval needed',
    ],
    [
      'Agent stock check',
      verified
        ? stale
          ? 'Retest recommended'
          : stockLabel(result.available)
        : pending
          ? 'Running…'
          : report?.probe === 'failed'
            ? 'Failed'
            : 'Unverified',
    ],
    ['Test notification', probe?.acknowledgedAt ? 'You confirmed receipt' : 'Unconfirmed'],
  ];
  return (
    <section className="drops-card drops-health" aria-labelledby="health-title">
      <div className="drops-row">
        <h2 id="health-title">Watch checks</h2>
        {report?.checked && (
          <small className="drops-muted">Schedule checked {new Date(report.checked).toLocaleTimeString()}</small>
        )}
      </div>
      <dl>
        {checks.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {!!report?.missingAlerts && (
        <div role="alert">
          Check named alerts in Station notifications. {report.missingAlerts} unconfirmed. To restore a dismissed alert, turn
          named alerts off and back on in Edit plan.
        </div>
      )}
      {probe && !report?.alertSent && !probe.acknowledgedAt && !pending && (
        <span>Test alert unverified. Check Station notifications.</span>
      )}
      {drop.alerts && timed && !ended && (
        <span>
          Named alerts ·{' '}
          {report?.missingAlerts === 0 && report.total && report.confirmed === report.total
            ? 'Scheduled'
            : 'Check the timeline'}
        </span>
      )}
      {drop.wallet && <span>Preferred checkout · {drop.wallet}, if offered</span>}
      {drop.maintain && <span>Maintenance on · Station must stay awake for scheduled checks.</span>}
      {changed && (
        <div className="drops-error">
          The store now lists {whenLabel(observed!, drop.timeZone)}. Review this time in Edit plan. Your reminder times are
          unchanged.
        </div>
      )}
      {ended && (
        <div>
          <strong>Release summary</strong>
          <div>
            {report?.outcomes?.length
              ? `${report.outcomes.filter((r) => r.worked).length} of ${report.outcomes.length} recorded runs completed. ${report.outcomes.filter((r) => r.failed).length} failed.`
              : 'No run receipts confirmed yet.'}
          </div>
          <div>
            {drop.lastCheck && Date.parse(drop.lastCheck.at) >= Date.parse(drop.opensAt!) && !drop.lastCheck.error
              ? `${stockLabel(drop.lastCheck.available)} at ${new Date(drop.lastCheck.at).toLocaleTimeString()}`
              : 'Release stock unverified.'}{' '}
            Only you can confirm a purchase.
          </div>
        </div>
      )}
      {!!report?.conflicts?.length && (
        <div role="alert">Review paused, duplicate or edited steps in Automations. {report.conflicts.join(' · ')}</div>
      )}
      {report?.permissions === false && (
        <span>Ask a Station operator to approve saved reads, stock checks and planning.</span>
      )}
      {pending && <span role="status">Waiting for the agent. This can take a few minutes. You can leave this view.</span>}
      {probe && !verified && !pending && (
        <span>Rehearsal unverified. Check the run in Automations before trying again.</span>
      )}
      {verified && (
        <div role="status">
          <strong>
            {result.issues.length ? 'Review these findings' : stale ? 'Rehearsal out of date' : 'Rehearsal passed'}
          </strong>{' '}
          · {new Date(result.at).toLocaleString()}
          {result.scenarios && (
            <details>
              <summary>
                Simulated releases · {result.scenarios.filter((t) => t.passed).length} of {result.scenarios.length} passed
              </summary>
              {result.scenarios.map((t) => (
                <div key={t.name}>
                  {t.name} · {t.passed ? 'Passed' : 'Failed'}
                </div>
              ))}
            </details>
          )}
          {result.issues.map((issue) => (
            <div key={issue}>{issue}</div>
          ))}
          {!result.issues.length && <div>Product, stock response and link checked. Checkout stays manual.</div>}
        </div>
      )}
      <div className="drops-actions">
        <button
          type="button"
          className="drops-ghost"
          disabled={busy || Boolean(pending) || !!edit}
          aria-expanded={confirm}
          onClick={() => setConfirm(!confirm)}
        >
          Run rehearsal
        </button>
        {report?.alertSent && probe && !probe.acknowledgedAt && (
          <button type="button" className="drops-ghost" disabled={busy} onClick={() => onAck(probe!.token)}>
            I received the test alert
          </button>
        )}
        <button
          type="button"
          className="drops-ghost"
          disabled={busy || confirm || !!edit || Boolean(pending)}
          onClick={() => {
            const selected = drop.triggers
              .filter((t) => active?.includes(t.atMs) && reminders.some((s) => s === t.purpose))
              .map((t) => t.purpose as Reminder);
            setEdit({
              reminders: drop.reminders ?? (selected.length ? selected : reminders),
              wallet: drop.wallet,
              maintain: drop.maintain,
              alerts: drop.alerts,
            });
          }}
        >
          Edit plan
        </button>
        <button type="button" disabled={busy} className="drops-quiet" onClick={onReview}>
          {ended ? 'Review and find next opening' : 'Review with agent'}
        </button>
      </div>
      {confirm && (
        <div role="group" aria-label="Confirm rehearsal" className="drops-confirm">
          <span>
            Run one agent turn to read the live page and test Station alerts. This may use model credits. Your reminders and
            stock history stay unchanged.
          </span>
          <button type="button" disabled={busy} className="drops-ghost" onClick={() => setConfirm(false)}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            className="drops-primary"
            onClick={() => {
              setConfirm(false);
              onTest();
            }}
          >
            Start test
          </button>
        </div>
      )}
      {edit && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!busy && (await onSave(edit))) setEdit(null);
          }}
        >
          {changed && (
            <label className="drops-confirm">
              <input
                type="checkbox"
                checked={!!edit.opensAt}
                onChange={(e) => setEdit({ ...edit, opensAt: e.target.checked ? observed! : undefined })}
              />
              Move selected reminders to {whenLabel(observed!, drop.timeZone)}
            </label>
          )}
          <PlanFields value={edit} change={setEdit} timed={timed} lead={drop.leadMinutes} />
          <div className="drops-actions">
            <button className="drops-ghost" type="button" disabled={busy} onClick={() => setEdit(null)}>
              Cancel
            </button>
            <button
              className="drops-primary"
              type="submit"
              disabled={busy || (timed && !edit.reminders?.length) || Boolean(edit.opensAt && edit.opensAt !== observed)}
            >
              Save plan
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
