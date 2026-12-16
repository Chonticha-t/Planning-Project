// Illustration beside the login form: a monitor showing a Capacity Leveling week,
// with a gate-load card and a "plan saved" toast. Pure SVG so it scales with the panel;
// colours come from the daisyUI theme and --login-ink (set by LoginModal).

const INK = "var(--login-ink)";
const BASE = "var(--color-base-100)";
const BASE2 = "var(--color-base-200)";
const BASE3 = "var(--color-base-300)";
const TEXT = "var(--color-base-content)";
const MUTED = "color-mix(in oklab, var(--color-base-content) 55%, transparent)";
const TINT = "color-mix(in oklab, var(--login-ink) 14%, var(--color-base-100))";
const SOFT = "color-mix(in oklab, var(--login-ink) 45%, var(--color-base-100))";
const RED = "#ef4444";
const BRAND = "#1e40af";

const NAV = ["Dashboard", "SO Balance", "Capacity", "Machine", "Overview"];
const SIDE = ["Monthly", "Weekly", "Daily", "Week Pool", "Settings"];
const KPIS: [string, string, boolean?][] = [["Lots", "128"], ["Avg load", "86%"], ["Overload", "1", true], ["On time", "97%"]];
// day label, load (1 = full), cards shown
const DAYS: [string, number, number][] = [["Mon 16", 0.72, 5], ["Tue 17", 0.88, 6], ["Wed 18", 1, 6], ["Thu 19", 0.82, 5], ["Fri 20", 0.64, 1]];
const MODELS = "BCDEFGHIJKLMNABCDEFGHIJ";
const GATE_BARS = [27, 33, 48, 33, 20];

const f = (fill: string) => ({ fill });

export function LoginShowcase() {
  let lot = 0;
  return (
    <svg viewBox="160 230 1300 920" className="w-full h-full max-w-[1000px]" aria-hidden="true" fontFamily="inherit">
      <defs>
        <filter id="login-card-shadow" x="-20%" y="-20%" width="140%" height="160%">
          <feDropShadow dx="0" dy="14" stdDeviation="16" floodColor={BRAND} floodOpacity="0.14" />
        </filter>
        <linearGradient id="login-stand" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" style={{ stopColor: BASE3 }} />
          <stop offset="1" style={{ stopColor: BASE }} />
        </linearGradient>
      </defs>

      <circle cx={1140} cy={545} r={295} fill={BRAND} />
      <circle cx={360} cy={822} r={182} style={f(SOFT)} opacity={0.7} />

      {/* stand */}
      <path d="M742 890h126l22 100H720Z" fill="url(#login-stand)" />
      <ellipse cx={805} cy={996} rx={160} ry={9} style={f(BASE3)} />

      {/* monitor */}
      <rect x={360} y={333} width={892} height={558} rx={22} fill="#1f2433" />
      <rect x={375} y={350} width={860} height={525} rx={8} style={f(BASE)} />
      <path d="M383 350h844a8 8 0 0 1 8 8v29H375v-29a8 8 0 0 1 8-8Z" fill={BRAND} />
      <text x={392} y={373} fontSize={14} fontWeight={700} fill="#fff">Planning</text>
      {NAV.map((n, i) => (
        <text key={n} x={485 + [0, 77, 158, 226, 291][i]} y={373} fontSize={11} fontWeight={n === "Capacity" ? 700 : 400} fill="#fff" opacity={n === "Capacity" ? 1 : 0.8}>{n}</text>
      ))}
      <rect x={642} y={384} width={50} height={2} fill="#fff" />

      {/* sidebar */}
      <rect x={502} y={387} width={1} height={488} style={f(BASE3)} />
      {SIDE.map((s, i) => (
        <g key={s}>
          {s === "Weekly" && <rect x={386} y={432} width={105} height={27} rx={4} fill={BRAND} />}
          <text x={395} y={418 + i * 31} fontSize={11} fontWeight={s === "Weekly" ? 700 : 400} style={f(s === "Weekly" ? "#fff" : MUTED)}>{s}</text>
        </g>
      ))}

      {/* header + KPIs */}
      <text x={520} y={415} fontSize={15} fontWeight={700} style={f(TEXT)}>Capacity Leveling · Week 47</text>
      <rect x={1145} y={401} width={73} height={19} rx={3} fill={BRAND} />
      <text x={1181.5} y={414.5} fontSize={10.5} fontWeight={700} fill="#fff" textAnchor="middle">Save plan</text>
      {KPIS.map(([label, value, bad], i) => (
        <g key={label}>
          <rect x={520.5 + i * 177} y={431.5} width={167} height={50} rx={4} style={{ fill: BASE, stroke: BASE3 }} />
          <text x={530 + i * 177} y={450} fontSize={10} style={f(MUTED)}>{label}</text>
          <text x={530 + i * 177} y={470} fontSize={16} fontWeight={700} style={f(bad ? RED : TEXT)}>{value}</text>
        </g>
      ))}

      {/* week board */}
      {DAYS.map(([day, load, cards], d) => {
        const x = 520 + d * 141;
        return (
          <g key={day}>
            <rect x={x} y={495} width={133} height={318} rx={6} style={f(BASE2)} />
            <text x={x + 7} y={512} fontSize={11} fontWeight={700} style={f(TEXT)}>{day}</text>
            <rect x={x + 7} y={519} width={119} height={3.5} rx={1.75} style={f(BASE3)} />
            <rect x={x + 7} y={519} width={119 * load} height={3.5} rx={1.75} style={f(load >= 1 ? RED : INK)} />
            {Array.from({ length: cards }, (_, c) => {
              lot += 1;
              const y = 531 + c * 43.5;
              return (
                <g key={c}>
                  <rect x={x + 7} y={y} width={119} height={37} rx={3} style={f(BASE)} />
                  <rect x={x + 7} y={y} width={3} height={37} style={f(c % 3 === 1 ? SOFT : INK)} />
                  <text x={x + 17} y={y + 15} fontSize={10.5} fontWeight={700} style={f(TEXT)}>Model {MODELS[lot - 1]}</text>
                  <text x={x + 17} y={y + 29} fontSize={9.5} style={f(MUTED)}>LOT-{String(lot).padStart(4, "0")}</text>
                </g>
              );
            })}
          </g>
        );
      })}

      {/* gate load card */}
      <g filter="url(#login-card-shadow)">
        <rect x={1085} y={558} width={278} height={234} rx={18} style={f(BASE)} />
      </g>
      <rect x={1106} y={578} width={46} height={46} rx={10} style={f(TINT)} />
      <path d="M1122 609v-8M1129 609v-14M1136 609v-10" strokeWidth={2.6} strokeLinecap="round" style={{ stroke: INK }} />
      <path d="M1333 595l5 6-5 6" fill="none" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" style={{ stroke: MUTED }} />
      <text x={1106} y={655} fontSize={18} fontWeight={600} style={f(TEXT)}>Gate load</text>
      <text x={1106} y={684} fontSize={14} style={f(MUTED)}>FFPC 78% · FVAC 85%</text>
      <text x={1106} y={707} fontSize={14} style={f(MUTED)}>
        FADL <tspan fontWeight={700} fill={RED}>104%</tspan> · FIN 82%
      </text>
      {GATE_BARS.map((h, i) => (
        <rect key={i} x={1106 + i * 48.5} y={772 - h} width={42} height={h} style={f(i === 2 ? RED : SOFT)} />
      ))}

      {/* plan saved toast */}
      <g filter="url(#login-card-shadow)">
        <rect x={903} y={1018} width={418} height={94} rx={16} style={f(BASE)} />
      </g>
      <rect x={925} y={1038} width={54} height={54} rx={11} style={f(TINT)} />
      <path d="M943 1065l7 7 13-14" fill="none" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" style={{ stroke: INK }} />
      <text x={998} y={1061} fontSize={18} fontWeight={600} style={f(TEXT)}>Plan saved</text>
      <text x={998} y={1083} fontSize={14} style={f(MUTED)}>Week 47 · 128 lots</text>
      <text x={1298} y={1060} fontSize={12.5} textAnchor="end" style={f(MUTED)}>Updated</text>
      <text x={1298} y={1078} fontSize={13} fontWeight={700} textAnchor="end" style={f(TEXT)}>08:30</text>
    </svg>
  );
}
