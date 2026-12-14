import { useState } from 'react';

/**
 * BidBot's run history: every plan run, skipped or missed slot, and run
 * started from the panel, newest first, as the extension recorded it. A row
 * opens to its steps -- each board and search title with what was found,
 * written, saved, held or failed, and why.
 *
 * The extension keeps an entry it could not send and sends it after a later
 * run, so an older run can appear after a newer one has; the list is ordered
 * by when each run started, not when it arrived.
 */

const COUNTS = [
  ['cards', 'Cards'],
  ['accepted', 'New'],
  ['duplicates', 'Applied before'],
  ['generated', 'Written'],
  ['saved', 'Saved'],
  ['held', 'Held'],
  ['failed', 'Failed'],
];

const total = (run, key) => (run.pairs || []).reduce((sum, pair) => sum + (Number(pair[key]) || 0), 0);

const when = (ms) =>
  ms
    ? new Date(ms).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : '';

const runName = (run) => run.planName || (run.kind === 'attended' ? 'Started from the panel' : 'Run');

function headline(run) {
  if (run.outcome === 'skipped' || run.outcome === 'missed') return run.reason || '';
  const parts = [`${total(run, 'saved')} saved`, `${total(run, 'held')} held`];
  const blocked = [...new Set((run.pairs || []).filter((p) => p.blocked).map((p) => p.board || p.source))];
  if (blocked.length) parts.push(`${blocked.join(', ')} blocked`);
  if (run.capReached?.length) parts.push(`daily cap reached for ${run.capReached.map((c) => c.applicant).join(', ')}`);
  return parts.join(' · ');
}

function Steps({ run }) {
  if (!run.pairs?.length) return <p className="panel-sub">Nothing ran.</p>;
  return (
    <div className="table-wrap runs-steps">
      <table>
        <thead>
          <tr>
            <th>Step</th>
            <th>Board · title</th>
            <th>Profile</th>
            {COUNTS.map(([key, label]) => (
              <th key={key}>{label}</th>
            ))}
            <th>Notes</th>
          </tr>
        </thead>
        <tbody>
          {run.pairs.map((pair, i) => (
            <tr key={i}>
              <td className="num">{pair.step ?? '–'}</td>
              <td>
                {pair.board || pair.source}
                {pair.title ? ` · “${pair.title}”` : ''}
              </td>
              <td>{pair.profile || ''}</td>
              {COUNTS.map(([key]) => (
                <td key={key} className="num">
                  {pair[key] || 0}
                </td>
              ))}
              <td className="runs-notes">
                {pair.blocked ? <div className="runs-flag">Blocked: {pair.blocked}</div> : null}
                {pair.skipped ? <div className="runs-flag">Skipped: {pair.skipped}</div> : null}
                {pair.note ? <div>{pair.note}</div> : null}
                {pair.retries ? <div>{pair.retries} retries</div> : null}
                {pair.capped ? <div>{pair.capped} over the daily cap</div> : null}
                {(pair.reasons || []).map((r, j) => (
                  <div key={j} className="runs-reason">
                    {r.kind}
                    {r.title ? ` · ${r.title}` : ''}
                    {r.company ? ` (${r.company})` : ''}: {r.reason}
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function RunsView({ runs }) {
  const [open, setOpen] = useState(null);
  if (!runs?.length) return null;

  return (
    <section className="panel runs">
      <div className="panel-head">
        <h2 className="panel-title">Runs</h2>
        <span className="chip">{runs.length}</span>
      </div>
      <p className="panel-sub">BidBot’s runs, newest first. Open one for its steps.</p>

      <ul className="runs-list">
        {runs.map((run) => (
          <li key={run.id} className={open === run.id ? 'open' : ''}>
            <button className="runs-row" onClick={() => setOpen((id) => (id === run.id ? null : run.id))} aria-expanded={open === run.id}>
              <span className="runs-when">{when(run.startedAt)}</span>
              <span className="runs-name">{runName(run)}</span>
              <span className={`runs-outcome ${run.outcome}`}>{run.outcome}</span>
              <span className="runs-line">{headline(run)}</span>
            </button>
            {open === run.id ? (
              <div className="runs-body">
                <p className="panel-sub">
                  {run.kind !== 'plan' ? 'Started from the panel' : run.manual ? 'Run now' : `Slot ${when(run.slot)}`}
                  {run.endedAt ? ` · ended ${when(run.endedAt)}` : ''}
                  {run.reason && run.outcome !== 'skipped' && run.outcome !== 'missed' ? ` · ${run.reason}` : ''}
                  {run.tokens?.total ? ` · ${run.tokens.total.toLocaleString()} OpenAI tokens` : ''}
                </p>
                <Steps run={run} />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
