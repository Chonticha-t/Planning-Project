// Edge cases of the MariaDB tbl_date working-day calendar (dd/mm/yyyy dates, two shifts per day).
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  CalendarError, calendarConfig, createCalendarIndex, loadCalendar, priorityForDayLeft, refreshSoCalendarFields,
} = require("../routes/10.17.87.244/Planning System/WorkingDayCalendar/workingCalendar");

// One tbl_date day: both shifts with the given results.
const day = (wDate, dayResult, nightResult = dayResult) => [
  { w_date: wDate, w_w: "D/S", w_result: dayResult },
  { w_date: wDate, w_w: "N/S", w_result: nightResult },
];
const isCalendarError = (error) => error instanceof CalendarError && error.code === "WORKING_CALENDAR_UNAVAILABLE";

test("w_date is read as dd/mm/yyyy, never as mm/dd/yyyy", () => {
  const calendar = createCalendarIndex(day("02/03/2026", "Holiday"), "2026-02-01", "2026-03-31");
  assert.equal(calendar.isWorking("2026-03-02"), false, "2 March is the holiday");
  assert.equal(calendar.isWorking("2026-02-03"), true, "3 February is untouched");
});

test("impossible and badly formatted source dates stop the calendar instead of shifting days", () => {
  for (const wDate of ["31/02/2026", "29/02/2027", "2026-03-02", "2/3/2026", "02/13/2026", null, 20260302]) {
    assert.throws(() => createCalendarIndex(day(wDate, "Holiday"), "2026-01-01", "2026-12-31"), isCalendarError, String(wDate));
  }
});

test("leap day 29 February is a real date in a leap year", () => {
  const calendar = createCalendarIndex(day("29/02/2028", "Holiday"), "2028-02-27", "2028-03-02");
  assert.equal(calendar.isWorking("2028-02-29"), false);
  assert.equal(calendar.dayLeft("2028-02-28", "2028-03-01"), 1, "the leap-day holiday is skipped");
});

test("a date missing from tbl_date counts as a working day, weekends included", () => {
  const calendar = createCalendarIndex([], "2026-11-28", "2026-11-30");
  assert.equal(calendar.isWorking("2026-11-28"), true, "Saturday with no row");
  assert.equal(calendar.isWorking("2026-11-29"), true, "Sunday with no row");
  assert.equal(calendar.dayLeft("2026-11-28", "2026-11-30"), 2);
});

test("one working shift makes the whole day a working day", () => {
  const calendar = createCalendarIndex([...day("01/12/2026", "Holiday", "Working day"), ...day("02/12/2026", "Working day", "Holiday")],
    "2026-12-01", "2026-12-02");
  assert.equal(calendar.isWorking("2026-12-01"), true);
  assert.equal(calendar.isWorking("2026-12-02"), true);
});

test("shiftsOpen keeps each shift's own result, and a date with no rows opens both", () => {
  const rows = [...day("07/12/2026", "Holiday", "Working day"), ...day("19/12/2026", "Working day", "Holiday"),
    ...day("20/12/2026", "Holiday")];
  const calendar = createCalendarIndex(rows, "2026-12-07", "2026-12-21");
  assert.deepEqual(calendar.shiftsOpen("2026-12-19"), { day: true, night: false });
  assert.deepEqual(calendar.shiftsOpen("2026-12-07"), { day: false, night: true });
  assert.deepEqual(calendar.shiftsOpen("2026-12-20"), { day: false, night: false });
  assert.deepEqual(calendar.shiftsOpen("2026-12-21"), { day: true, night: true }, "a date with no row");
  assert.equal(calendar.isWorking("2026-12-19"), true, "the day still counts as one working day");
  assert.throws(() => calendar.shiftsOpen("2026-12-22"), isCalendarError);
  assert.throws(() => calendar.shiftsOpen("19/12/2026"), isCalendarError);
});

test("a day with only one shift row, conflicting rows or unknown values is rejected", () => {
  const range = ["2026-12-01", "2026-12-31"];
  const cases = {
    "missing N/S": [{ w_date: "01/12/2026", w_w: "D/S", w_result: "Holiday" }],
    "conflicting D/S": [...day("01/12/2026", "Holiday"), { w_date: "01/12/2026", w_w: "D/S", w_result: "Working day" }],
    "unknown shift": [{ w_date: "01/12/2026", w_w: "A/S", w_result: "Holiday" }],
    "wrong case result": day("01/12/2026", "Working Day"),
    "blank result": day("01/12/2026", ""),
  };
  for (const [name, rows] of Object.entries(cases)) {
    assert.throws(() => createCalendarIndex(rows, ...range), isCalendarError, name);
  }
});

test("an identical duplicate row is accepted", () => {
  const calendar = createCalendarIndex([...day("01/12/2026", "Holiday"), ...day("01/12/2026", "Holiday")], "2026-12-01", "2026-12-01");
  assert.equal(calendar.isWorking("2026-12-01"), false);
});

test("rows outside the requested range are ignored even when their shift values are unknown", () => {
  const rows = [{ w_date: "15/01/2027", w_w: "X", w_result: "?" }, ...day("01/12/2026", "Holiday")];
  const calendar = createCalendarIndex(rows, "2026-12-01", "2026-12-31");
  assert.equal(calendar.isWorking("2026-12-01"), false);
});

test("dayLeft skips holidays, goes negative for past targets and crosses the year end", () => {
  const rows = [...day("26/12/2026", "Holiday"), ...day("27/12/2026", "Holiday"), ...day("01/01/2027", "Holiday")];
  const calendar = createCalendarIndex(rows, "2026-12-24", "2027-01-04");
  assert.equal(calendar.dayLeft("2026-12-25", "2026-12-28"), 1, "Fri to Mon over a holiday weekend");
  assert.equal(calendar.dayLeft("2026-12-31", "2027-01-02"), 1, "New Year's Day is skipped");
  assert.equal(calendar.dayLeft("2026-12-28", "2026-12-25"), -1);
  assert.equal(calendar.dayLeft("2026-12-26", "2026-12-27"), 0, "between two holidays");
});

test("dates outside the loaded range or in the wrong format throw instead of guessing", () => {
  const calendar = createCalendarIndex([], "2026-12-01", "2026-12-10");
  for (const call of [
    () => calendar.isWorking("2026-11-30"),
    () => calendar.isWorking("2026-12-11"),
    () => calendar.isWorking("01/12/2026"),
    () => calendar.dayLeft("2026-12-01", "2026-12-31"),
  ]) assert.throws(call, isCalendarError);
});

test("an inverted or invalid range is rejected", () => {
  assert.throws(() => createCalendarIndex([], "2026-12-10", "2026-12-01"), isCalendarError);
  assert.throws(() => createCalendarIndex([], "2026-02-30", "2026-03-01"), isCalendarError);
  assert.throws(() => createCalendarIndex(null, "2026-12-01", "2026-12-02"), isCalendarError);
});

test("priority boundaries follow the working days left", () => {
  const expected = [[-5, "Urgent"], [-1, "Urgent"], [0, "High"], [3, "High"], [4, "Top"], [7, "Top"],
    [8, "Next Week"], [14, "Next Week"], [15, "Next Plan"], [400, "Next Plan"]];
  for (const [days, priority] of expected) assert.equal(priorityForDayLeft(days), priority, String(days));
  for (const days of [1.5, NaN, Infinity, "3", null]) assert.throws(() => priorityForDayLeft(days), isCalendarError, String(days));
});

test("calendarConfig reads the generic MARIADB_* names and defaults the port to 3306", () => {
  const config = calendarConfig({ MARIADB_HOST: "db", MARIADB_USER: "u", MARIADB_PASSWORD: "", MARIADB_DATABASE: "d" });
  assert.deepEqual(config, { host: "db", user: "u", password: "", database: "d", port: 3306 });
});

test("calendarConfig picks the only suffixed group, or the one named by MARIADB_ENV_SUFFIX", () => {
  const group = (suffix, host) => ({
    [`MARIADB_HOST_NAME_${suffix}`]: host, [`MARIADB_PORTS_${suffix}`]: "3307",
    [`MARIADB_USER_NAME_${suffix}`]: "u", [`MARIADB_PASSWORD_${suffix}`]: "p", [`MARIADB_DATABASE_NAME_${suffix}`]: "d",
  });
  assert.equal(calendarConfig(group("A", "host-a")).host, "host-a");
  assert.equal(calendarConfig(group("A", "host-a")).port, 3307);
  const both = { ...group("A", "host-a"), ...group("B", "host-b") };
  assert.throws(() => calendarConfig(both), isCalendarError, "two groups are ambiguous");
  assert.equal(calendarConfig({ ...both, MARIADB_ENV_SUFFIX: "B" }).host, "host-b");
  assert.throws(() => calendarConfig({ ...both, MARIADB_ENV_SUFFIX: "C" }), isCalendarError, "a suffix with no group");
  assert.throws(() => calendarConfig({}), isCalendarError, "nothing configured");
});

test("calendarConfig rejects blank required values and bad ports", () => {
  const base = { MARIADB_HOST: "db", MARIADB_USER: "u", MARIADB_PASSWORD: "p", MARIADB_DATABASE: "d" };
  for (const override of [{ MARIADB_HOST: "  " }, { MARIADB_USER: "" }, { MARIADB_DATABASE: undefined }, { MARIADB_PASSWORD: undefined }]) {
    assert.throws(() => calendarConfig({ ...base, ...override }), isCalendarError, JSON.stringify(override));
  }
  for (const port of ["abc", "0", "65536", "33.5", ""]) {
    assert.throws(() => calendarConfig({ ...base, MARIADB_PORT: port }), isCalendarError, `port ${JSON.stringify(port)}`);
  }
});

const environment = { MARIADB_HOST: "db", MARIADB_USER: "u", MARIADB_PASSWORD: "secret-pw", MARIADB_DATABASE: "d" };
const fakeConnection = ({ rows = [], failOn = null } = {}) => {
  const log = [];
  const connection = {
    async query(sql, params) {
      log.push(sql.trim().split(/\s+/)[0]);
      if (failOn && sql.includes(failOn)) throw new Error("ER_ACCESS_DENIED for secret-pw@db");
      return sql.includes("tbl_date") ? rows : [];
    },
    async rollback() { log.push("rollback"); },
    async end() { log.push("end"); },
  };
  return { log, connect: async (config) => { log.push(["connect", config.dateStrings, config.port]); return connection; } };
};

test("loadCalendar reads one read-only transaction and always closes the connection", async () => {
  const { log, connect } = fakeConnection({ rows: day("01/12/2026", "Holiday") });
  const calendar = await loadCalendar("2026-12-01", "2026-12-02", { environment, connect });
  assert.equal(calendar.isWorking("2026-12-01"), false);
  assert.deepEqual(log, [["connect", true, 3306], "START", "SELECT", "rollback", "end"]);
});

test("loadCalendar hides driver errors, keeps CalendarError messages and still closes the connection", async () => {
  const failed = fakeConnection({ failOn: "tbl_date" });
  await assert.rejects(loadCalendar("2026-12-01", "2026-12-02", { environment, connect: failed.connect }), (error) => {
    assert.ok(isCalendarError(error));
    assert.doesNotMatch(error.message, /secret-pw|ER_ACCESS/);
    return true;
  });
  assert.deepEqual(failed.log.slice(-2), ["rollback", "end"]);

  const badData = fakeConnection({ rows: [{ w_date: "01/12/2026", w_w: "D/S", w_result: "Holiday" }] });
  await assert.rejects(loadCalendar("2026-12-01", "2026-12-02", { environment, connect: badData.connect }), /missing a required shift/);
  assert.deepEqual(badData.log.slice(-2), ["rollback", "end"]);
});

test("loadCalendar validates the range before it connects and survives a failed connect", async () => {
  let connects = 0;
  const connect = async () => { connects++; throw new Error("ECONNREFUSED"); };
  await assert.rejects(loadCalendar("2026-12-02", "2026-12-01", { environment, connect }), isCalendarError);
  assert.equal(connects, 0);
  await assert.rejects(loadCalendar("2026-12-01", "2026-12-02", { environment, connect }), isCalendarError);
  assert.equal(connects, 1);
});

test("refreshSoCalendarFields loads one range from the earliest to the latest date, today included", async () => {
  const ranges = [];
  const client = { query: async () => ({ rows: [{ today: "2026-12-10" }] }) };
  const soList = [{ ship_to_p1: "2026-12-20" }, { ship_to_p1: "2026-12-01" }, { ship_to_p1: "2026-12-11" }];
  await refreshSoCalendarFields(client, soList, async (start, end) => {
    ranges.push([start, end]);
    return createCalendarIndex([], start, end);
  });
  assert.deepEqual(ranges, [["2026-12-01", "2026-12-20"]]);
  assert.deepEqual(soList.map((so) => [so.base_day_left, so.base_priority]),
    [[10, "Next Week"], [-9, "Urgent"], [1, "High"]]);
});

test("refreshSoCalendarFields does nothing for an empty list and rejects a bad ship date before loading", async () => {
  let queries = 0, loads = 0;
  const client = { query: async () => { queries++; return { rows: [{ today: "2026-12-10" }] }; } };
  await refreshSoCalendarFields(client, [], async () => { loads++; });
  assert.equal(queries, 0);
  await assert.rejects(refreshSoCalendarFields(client, [{ ship_to_p1: "10/12/2026" }], async () => { loads++; }), isCalendarError);
  await assert.rejects(refreshSoCalendarFields(client, [{ ship_to_p1: null }], async () => { loads++; }), isCalendarError);
  assert.equal(loads, 0);
});
