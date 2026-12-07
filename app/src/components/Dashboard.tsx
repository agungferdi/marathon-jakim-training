import { useMemo, useState } from 'react';
import { addDays, fmtClock, fmtPace, fmtShort, fmtWeekday, fromKey, toKey } from '../plan/dates';
import {
  checkRun,
  dueSessions,
  fmtKm,
  recentEasyPace,
  weeklyTotals,
  type LogBook,
} from '../log/log';
import { StatusIcon } from './RunLog';
import { WeeklyChart } from './WeeklyChart';

interface Props {
  logs: LogBook;
  today: Date;
  currentWeek: number;
  /** the session to point at when nothing is logged yet */
  firstKey: string | null;
  onOpen: (key: string) => void;
  onPickWeek: (week: number) => void;
}

const SHOW = 8;

export function Dashboard({ logs, today, currentWeek, firstKey, onOpen, onPickWeek }: Props) {
  const todayKey = toKey(today);
  const [showAll, setShowAll] = useState(false);

  const data = useMemo(() => {
    const due = dueSessions(logs, todayKey);
    const logged = due.filter((s) => logs[s.date]);
    const onPlan = logged.filter((s) => checkRun(s, logs[s.date]).onPlan).length;
    const totals = weeklyTotals(logs);
    const runKm = logged.reduce((a, s) => a + logs[s.date].km, 0);
    const plannedKm = due.reduce((a, s) => a + s.km, 0);
    const week = currentWeek >= 0 ? totals[currentWeek] : null;
    const easyPace = recentEasyPace(logs, todayKey, toKey(addDays(today, -27)));
    return { due, logged, onPlan, totals, runKm, plannedKm, week, easyPace };
  }, [logs, todayKey, today, currentWeek]);

  const rows = [...data.due].reverse();
  const visible = showAll ? rows : rows.slice(0, SHOW);
  const hasLogs = data.logged.length > 0;

  return (
    <section className="block" id="log" aria-labelledby="log-title">
      <div className="block__head">
        <h2 className="block__title" id="log-title">
          Your training log
        </h2>
        <p className="block__lead">
          Every run you mark as done lands here, checked against the plan. Open a day in the calendar to log or edit it.
        </p>
      </div>

      <dl className="dash">
        <div className="dash__stat">
          <dt>Runs done</dt>
          <dd>
            {data.logged.length}
            <small> of {data.due.length}</small>
          </dd>
          <p>{hasLogs ? `${data.onPlan} on plan` : 'due so far'}</p>
        </div>
        <div className="dash__stat">
          <dt>Distance run</dt>
          <dd>
            {fmtKm(Math.round(data.runKm * 10) / 10)}
            <small> km</small>
          </dd>
          <p>of {fmtKm(Math.round(data.plannedKm * 10) / 10)} km planned so far</p>
        </div>
        <div className="dash__stat">
          <dt>This week</dt>
          <dd>
            {data.week ? fmtKm(data.week.run) : '–'}
            <small> km</small>
          </dd>
          <p>{data.week ? `of ${fmtKm(data.week.planned)} km planned` : 'The block hasn’t started'}</p>
        </div>
        <div className="dash__stat">
          <dt>Base-run pace</dt>
          <dd>
            {data.easyPace ? fmtPace(data.easyPace) : '–'}
            {data.easyPace && <small> /km</small>}
          </dd>
          <p>average over the last 4 weeks</p>
        </div>
      </dl>

      <WeeklyChart totals={data.totals} currentWeek={currentWeek} onPickWeek={onPickWeek} />

      <h3 className="dash__h">Runs so far</h3>
      {hasLogs ? (
        <>
          <div className="tablewrap">
            <table className="runs">
              <thead>
                <tr>
                  <th scope="col">Day</th>
                  <th scope="col">Session</th>
                  <th scope="col" className="num">
                    Distance
                  </th>
                  <th scope="col" className="num">
                    Time
                  </th>
                  <th scope="col" className="num">
                    Pace
                  </th>
                  <th scope="col">Against the plan</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((s) => {
                  const l = logs[s.date];
                  const c = l ? checkRun(s, l) : null;
                  const d = fromKey(s.date);
                  return (
                    <tr key={s.date} className={l ? '' : 'is-missed'}>
                      <th scope="row">
                        <button className="runs__day" onClick={() => onOpen(s.date)}>
                          {fmtWeekday(d)} {fmtShort(d)}
                        </button>
                      </th>
                      <td>{s.title}</td>
                      <td className="num">
                        {l ? `${fmtKm(l.km)} km` : '–'}
                        <span className="runs__plan">of {fmtKm(s.km)}</span>
                      </td>
                      <td className="num">{l ? fmtClock(l.sec) : '–'}</td>
                      <td className="num">{l ? fmtPace(l.sec / l.km) : '–'}</td>
                      <td>
                        {c ? (
                          <span className={`runs__check ${c.onPlan ? 'is-on' : 'is-off'}`}>
                            <StatusIcon ok={c.onPlan} />
                            {c.tag}
                          </span>
                        ) : (
                          <span className="runs__missed">Not logged</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.length > SHOW && (
            <button className="btn btn--ghost dash__more" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Show fewer' : `Show all ${rows.length} runs`}
            </button>
          )}
        </>
      ) : (
        <div className="dash__empty">
          <p>
            No runs logged yet. After a run, open the day in the calendar and press <strong>Mark as done</strong>. It
            saves the planned distance and time, and you can change them to what you actually ran.
          </p>
          {firstKey && (
            <button className="btn btn--ink" onClick={() => onOpen(firstKey)}>
              Open {firstKey === todayKey ? 'today’s' : 'the next'} session
            </button>
          )}
        </div>
      )}
    </section>
  );
}
