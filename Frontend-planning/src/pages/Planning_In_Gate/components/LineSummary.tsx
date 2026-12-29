import type { ReactNode } from "react";
import { ChevronDown, CircleCheck, Factory, Layers, Moon, Sun, type LucideIcon } from "lucide-react";
import type { LineBoardData } from "../hooks/useLineBoard";
import type { OutputRow } from "../utils/finishedPlan";
import { shiftEndText, shiftHoursText, stopTakes } from "../utils/extraLines";
import type { ShiftsOff } from "./LineBoard";
import "../lineBoard.css";

/** The colours of the same shift's block in the Lines table. */
const SHIFTS = [
  { code: "day", title: "Day shift", short: "D/S", start: "08:00", Icon: Sun, tone: "bg-(--lb-day-band) text-(--lb-day)" },
  { code: "night", title: "Night shift", short: "N/S", start: "20:00", Icon: Moon, tone: "bg-(--lb-night-band) text-(--lb-night)" },
] as const;
const PLAIN = "bg-(--lb-other-band) text-(--lb-muted)";

/**
 * The gate's day at a glance, above the Lines table: a card for the lines, one for each shift, one for the queue
 * and one for the lots finished.
 * `title` (on hover over the gate) tells which plan revision and In Gate order the queue follows.
 */
export function LineSummary({ board, gate, title, shiftsOff, output, onShowOutput }: {
  board: LineBoardData;
  gate: string;
  title: string;
  shiftsOff: ShiftsOff;
  /** The lots finished on the day; null until they are known. */
  output: readonly OutputRow[] | null;
  /** Goes to the OUTPUT list below the lines. */
  onShowOutput: () => void;
}) {
  const { mp, setup, running, closed, placed, over, capacity, opened, stopped, lineTotal, schedule, otOn } = board;
  const late = output?.filter((row) => row.timing === "Late").length ?? 0;
  return <div className="line-board grid gap-2.5 text-xs tabular-nums text-base-content sm:grid-cols-2 lg:grid-cols-5 sm:max-lg:[&>section:last-of-type]:col-span-2">
    <Card Icon={Factory} tone={PLAIN} heading={<span className="cursor-help" title={title}>{gate}</span>}>
      {mp ? <Figure value={running} unit={running === 1 ? "line used" : "lines used"} title="Lines with lots in D/S or N/S. How many can open follows the people entered." />
        : <Figure value={running} unit={`/ ${lineTotal} lines`} />}
      {closed.length > 0 && <span className="text-(--lb-muted)" title="Machines not running in the capacity setting">Off: {closed.map((option) => option.label).join(", ")}</span>}
    </Card>
    {SHIFTS.map(({ code, title: name, short, start, Icon, tone }) => {
      const shift = capacity?.shifts?.[code];
      const quota = mp?.day.plan.shifts[code];
      const heading = <>{name}<span className="rounded border border-(--lb-rule) px-1.5 text-[11px] font-semibold leading-4 text-(--lb-muted)">{short}</span></>;
      if (!shift?.open) {
        return <Card key={code} Icon={Icon} tone={PLAIN} heading={heading}>
          <span className="text-sm font-semibold leading-6 text-(--lb-muted)" title={shiftsOff[code]?.reason}>{shiftsOff[code]?.label ?? "Off"}</span>
        </Card>;
      }
      const added = opened.filter((line) => line.shifts[code]);
      const taken = stopped.filter((line) => stopTakes(line.stop, code, { otOn: otOn[code], schedule }));
      return <Card key={code} Icon={Icon} tone={tone} heading={heading}
        aside={<span className="whitespace-nowrap text-(--lb-muted)" title={shiftHoursText(code, otOn[code], schedule)}>{start}–{shiftEndText(code, otOn[code], schedule)}</span>}>
        {!mp && <Figure value={shift.mc ?? "—"} unit="MC" />}
        {!mp && Boolean(shift.manpower) && <Figure value={shift.manpower} unit="manpower" />}
        {quota?.open && <Quota used={quota.linesUsed} total={quota.lines} unit="lines" noLimit="No max lines entered: as many as the people allow" />}
        {quota?.open && <Quota used={quota.peopleUsed} total={quota.people} unit="people" noLimit="People not entered in Capacity Configuration, so there is no limit" />}
        {mp && shift.timeLeft === 0 ? <Tag>Shift ended</Tag> : shift.otOn && <Tag>OT</Tag>}
        {added.map((line) => <Tag key={line.key} title={`${line.label} added`}>+ {line.label}</Tag>)}
        {taken.map((line) => <Tag key={line.key} title={`${line.label} stopped`}>− {line.label}</Tag>)}
      </Card>;
    })}
    <Card Icon={Layers} tone={PLAIN} heading="Queue">
      <Figure value={placed.length} unit={placed.length === 1 ? "lot waiting" : "lots waiting"} />
      <Figure value={over} unit="over capacity" tone={over > 0 ? "text-(--lb-red)" : undefined} />
    </Card>
    <Card Icon={CircleCheck} tone="bg-(--lb-done-band) text-(--lb-green)" heading="Output"
      aside={output && output.length > 0 && <button type="button" onClick={onShowOutput} title={`Go to the lots finished at ${gate} on this date`}
        className="-my-0.5 -mr-1.5 inline-flex cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-0.5 font-semibold text-(--lb-green) transition-colors hover:bg-(--lb-done-band)">
        View list<ChevronDown size={13} aria-hidden />
      </button>}>
      <Figure value={output ? output.length : "—"} unit={output?.length === 1 ? "lot finished" : "lots finished"} />
      {late > 0 && <Figure value={late} unit="late" tone="text-(--lb-yellow)" title="Finished after their planned date in the current plan" />}
    </Card>
    {mp && SHIFTS.some(({ code }) => mp.day.shifts[code].open && mp.day.shifts[code].people === null) && <Warning>
      People are not entered for every shift, so they do not limit the lines. Enter them in Capacity Configuration.
    </Warning>}
    {setup.assumed && <Warning>
      Line count unavailable from the server. Restart the backend to read MC per shift; showing 1 line.
    </Warning>}
  </div>;
}

/** One card: a tinted icon, a heading with a note or button on its right, then the figures. */
const Card = ({ Icon, tone, heading, aside, children }: { Icon: LucideIcon; tone: string; heading: ReactNode; aside?: ReactNode; children: ReactNode }) =>
  <section className="flex items-start gap-3 rounded-2xl border border-base-300 bg-base-100 p-4 shadow-xs lg:max-xl:gap-2.5 lg:max-xl:p-3">
    <span aria-hidden className={`grid size-10 shrink-0 place-items-center rounded-xl ${tone}`}><Icon size={20} /></span>
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h3 className="flex items-center gap-2 text-sm font-bold">{heading}</h3>
        {aside}
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">{children}</div>
    </div>
  </section>;

const Figure = ({ value, unit, tone = "", title }: { value: ReactNode; unit: string; tone?: string; title?: string }) =>
  <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap" title={title}>
    <span className={`text-xl font-bold leading-6 ${tone}`}>{value}</span>
    <span className={tone || "text-(--lb-muted)"}>{unit}</span>
  </span>;

/** AT-FIN: what the shift uses of its lines or people. `total` null = no limit. */
const Quota = ({ used, total, unit, noLimit }: { used: number; total: number | null; unit: string; noLimit: string }) =>
  <Figure value={used} unit={total === null ? unit : `/ ${total} ${unit}`}
    title={total === null ? noLimit : `${used} of ${total} ${unit} used, ${Math.max(0, total - used)} left`} />;

const Tag = ({ title, children }: { title?: string; children: ReactNode }) =>
  <span className="rounded border border-base-content/20 px-1.5 text-[11px] font-semibold leading-4 text-(--lb-muted)" title={title}>{children}</span>;

const Warning = ({ children }: { children: ReactNode }) =>
  <p className="col-span-full rounded-lg bg-(--lb-day-band) px-3 py-2 text-(--lb-day)">{children}</p>;
