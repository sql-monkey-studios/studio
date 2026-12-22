'use strict';

// Every amount, name and address below is made up.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'Code.gs'), 'utf8');

function load(globals = {}) {
  const context = vm.createContext({ ...globals });
  vm.runInContext(source, context, { filename: 'Code.gs' });
  return context;
}

// Values made inside the vm have other prototypes; compare them as plain data.
const plain = (value) => JSON.parse(JSON.stringify(value));

// Columns: date, item, type, amount, seats, billed, project, paid by, receipt, ended, notes.
function row(over = {}) {
  const line = {
    date: '2026-01-10', item: 'Example hosting', type: 'subscription', amount: 10,
    seats: '', billed: 'monthly', project: 'hive', paidBy: 'Ada', receipt: 'Ada',
    ended: '', notes: '', ...over,
  };
  return [line.date, line.item, line.type, line.amount, line.seats, line.billed,
    line.project, line.paidBy, line.receipt, line.ended, line.notes];
}

const oneOff = (over) => row({ type: 'one-off', billed: '', ...over });

const app = load();
const lineFrom = (over) => {
  const read = app.readRows_([row(over)]);
  assert.deepStrictEqual(plain(read.problems), []);
  return read.lines[0];
};
const dates = (over, through) => plain(app.paymentDates_(lineFrom(over), through));

test('monthly payments stay anchored on the first day, clamped to short months', () => {
  assert.deepStrictEqual(dates({ date: '2026-01-31' }, '2026-05-31'),
    ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
  assert.deepStrictEqual(dates({ date: '2028-01-29' }, '2028-03-29'),
    ['2028-01-29', '2028-02-29', '2028-03-29']);
  assert.deepStrictEqual(dates({ date: '2026-11-30' }, '2027-03-30'),
    ['2026-11-30', '2026-12-30', '2027-01-30', '2027-02-28', '2027-03-30']);
});

test('yearly payments from 29 February return to it in leap years', () => {
  assert.deepStrictEqual(dates({ date: '2028-02-29', billed: 'yearly' }, '2032-02-29'),
    ['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29']);
});

test('a payment on the end date or later does not count', () => {
  assert.deepStrictEqual(dates({ date: '2026-01-10', ended: '2026-03-10' }, '2026-12-31'),
    ['2026-01-10', '2026-02-10']);
  assert.deepStrictEqual(dates({ date: '2026-01-10', ended: '2026-03-11' }, '2026-12-31'),
    ['2026-01-10', '2026-02-10', '2026-03-10']);
});

test('a one-off is paid once', () => {
  assert.deepStrictEqual(dates({ type: 'one-off', billed: '' }, '2027-12-31'), ['2026-01-10']);
});

test('a line dated after the day asked about has no payments yet', () => {
  assert.deepStrictEqual(dates({ date: '2026-06-01' }, '2026-05-31'), []);
});

test('unreadable lines are reported with their row number and why, not dropped', () => {
  const read = app.readRows_([
    row(),
    row({ date: '2026-02-30' }),
    row({ date: 'last Tuesday' }),
    row({ amount: 'ten' }),
    row({ amount: -4 }),
    row({ amount: 1.005 }),
    row({ type: 'rental' }),
    row({ billed: 'weekly' }),
    row({ project: 'other' }),
    row({ paidBy: '  ' }),
    row({ item: '' }),
    row({ type: 'per-seat', seats: 1.5 }),
    row({ type: 'per-seat', seats: '' }),
    row({ seats: 2 }),
    oneOff({ billed: 'monthly' }),
    row({ ended: '2025-12-31' }),
    row({ date: '0026-01-10' }),
    ['', '', '', '', '', '', '', '', '', '', ''],
    row(),
  ]);
  assert.deepStrictEqual(plain(read.lines.map((line) => line.row)), [2, 20]);
  assert.deepStrictEqual(plain(read.problems.map((p) => [p.row, p.reason.split(' must')[0]])), [
    [3, 'Date first paid'],
    [4, 'Date first paid'],
    [5, 'Amount (USD)'],
    [6, 'Amount (USD)'],
    [7, 'Amount (USD)'],
    [8, 'Type'],
    [9, 'Billed'],
    [10, 'Project'],
    [11, 'Paid by is required'],
    [12, 'Item is required'],
    [13, 'Seats'],
    [14, 'Seats'],
    [15, 'Seats'],
    [16, 'Billed'],
    [17, 'Date ended'],
    [18, 'Date first paid'],
  ]);
});

test('amounts are held in cents, however they were typed', () => {
  for (const [typed, cents] of [[0.1, 10], ['12.5', 1250], ['$1,234.56', 123456], [19.99, 1999]]) {
    assert.strictEqual(lineFrom({ amount: typed }).cents, cents, String(typed));
  }
});

const linesFrom = (...rows) => app.readRows_(rows).lines;
const summary = (today, ...rows) => plain(app.summarize_(linesFrom(...rows), today));

test('total and monthly spend count every payment up to today', () => {
  const got = summary('2026-03-10',
    row({ date: '2026-01-10', amount: 10 }),
    oneOff({ date: '2026-03-01', amount: 7.25 }),
    oneOff({ date: '2026-03-11', amount: 1000 }));
  assert.strictEqual(got.totalCents, 3725);
  assert.deepStrictEqual(got.months, [
    { month: '2026-01', cents: 1000 },
    { month: '2026-02', cents: 1000 },
    { month: '2026-03', cents: 1725 },
  ]);
});

test('a month with no spend between two others still has its row', () => {
  const got = summary('2026-03-01', oneOff({ date: '2025-12-05', amount: 2 }),
    oneOff({ date: '2026-02-05', amount: 3 }));
  assert.deepStrictEqual(got.months.map((m) => [m.month, m.cents]),
    [['2025-12', 200], ['2026-01', 0], ['2026-02', 300], ['2026-03', 0]]);
});

test('many small amounts add up without drifting', () => {
  const rows = Array.from({ length: 10 }, () => oneOff({ amount: 0.1 }));
  assert.strictEqual(summary('2026-02-01', ...rows).totalCents, 100);
});

test('a per-seat line costs the amount times the seats', () => {
  const got = summary('2026-02-15', row({ type: 'per-seat', amount: 4, seats: 3 }));
  assert.strictEqual(got.totalCents, 2400);
  assert.strictEqual(got.monthlyCents, 1200);
});

test('running monthly cost is monthly lines plus a twelfth of yearly ones', () => {
  const got = summary('2026-06-01',
    row({ amount: 10 }),
    row({ billed: 'yearly', amount: 100 }),
    row({ amount: 50, ended: '2026-06-01' }),
    row({ amount: 3, ended: '2026-07-01' }),
    row({ date: '2026-06-02', amount: 500 }),
    oneOff({ amount: 900 }));
  assert.strictEqual(got.monthlyCents, 2133);
});

test('each project has its total and monthly cost, studio-wide on its own row', () => {
  const got = summary('2026-01-15',
    row({ project: 'hive', amount: 10 }),
    oneOff({ project: 'studio-wide', amount: 20 }),
    row({ project: 'studio-wide', billed: 'yearly', amount: 24 }));
  assert.deepStrictEqual(got.projects, [
    { project: 'pickfight', totalCents: 0, monthlyCents: 0 },
    { project: 'derelict', totalCents: 0, monthlyCents: 0 },
    { project: 'match3', totalCents: 0, monthlyCents: 0 },
    { project: 'hive', totalCents: 1000, monthlyCents: 1000 },
    { project: 'studio-wide', totalCents: 4400, monthlyCents: 200 },
  ]);
});

test('each person has a running total of what they paid', () => {
  const got = summary('2026-02-10',
    row({ paidBy: 'Ada', amount: 10 }),
    oneOff({ paidBy: 'Grace', amount: 5 }),
    oneOff({ paidBy: 'ada ', amount: 1 }),
    oneOff({ paidBy: 'Linus', date: '2026-05-01' }));
  assert.deepStrictEqual(got.people, [{ name: 'Ada', cents: 2100 }, { name: 'Grace', cents: 500 }]);
});

const renewals = (today, ...rows) => plain(app.renewals_(linesFrom(...rows), today, 30))
  .map((r) => [r.item, r.date, r.daysAway]);

test('renewals cover today through 30 days out', () => {
  assert.deepStrictEqual(renewals('2026-03-01',
    row({ item: 'today', date: '2026-02-01' }),
    row({ item: 'day30', date: '2026-02-28', billed: 'monthly', ended: '' }),
    row({ item: 'edge30', date: '2025-03-31', billed: 'yearly' }),
    row({ item: 'day31', date: '2025-04-01', billed: 'yearly' }),
    oneOff({ item: 'once', date: '2026-02-01' })),
  [['today', '2026-03-01', 0], ['day30', '2026-03-28', 27], ['edge30', '2026-03-31', 30]]);
});

test('a line dated in the future is listed once it is within 30 days', () => {
  assert.deepStrictEqual(renewals('2026-03-01',
    row({ item: 'planned', date: '2026-03-20' }),
    row({ item: 'later', date: '2026-04-15' })),
  [['planned', '2026-03-20', 19]]);
});

test('a one-off dated in the future is not a renewal', () => {
  assert.deepStrictEqual(renewals('2026-03-01', oneOff({ date: '2026-03-10' })), []);
});

test('a first payment made today is not announced as a renewal', () => {
  assert.deepStrictEqual(renewals('2026-03-01', row({ date: '2026-03-01' })), []);
});

test('an ended line does not renew on or after its end date', () => {
  assert.deepStrictEqual(renewals('2026-03-01', row({ date: '2026-01-05', ended: '2026-03-05' })), []);
});

const due = (today, rows, sent = {}) => app.dueNotices_(linesFrom(...rows), today, sent);

test('a notice is due from 14 days before a renewal, not earlier', () => {
  const rows = [row({ date: '2025-03-15', billed: 'yearly' })];
  assert.strictEqual(due('2026-02-28', rows).length, 0);
  assert.strictEqual(due('2026-03-01', rows).length, 1);
  assert.strictEqual(due('2026-03-15', rows).length, 1);
});

test('a sent notice stays sent when other lines change or a row is inserted above', () => {
  const rows = [row({ date: '2025-12-10' })];
  const [notice] = due('2026-03-01', rows);
  const sent = { [notice.key]: '2026-03-01' };
  assert.strictEqual(due('2026-03-02', [oneOff({ item: 'new' }), ...rows], sent).length, 0);
  assert.strictEqual(due('2026-03-02', [row({ date: '2025-12-10', notes: 'edited' })], sent).length, 0);
});

test('correcting the capitals of an item or payer does not send it again', () => {
  const [notice] = due('2026-03-01', [row({ item: 'Example hosting', date: '2025-12-10' })]);
  const fixed = [row({ item: 'example Hosting', date: '2025-12-10', paidBy: 'ADA' })];
  assert.strictEqual(due('2026-03-02', fixed, { [notice.key]: '2026-03-01' }).length, 0);
});

test('a like line put above a notified one gets the notice, and the old one stays sent', () => {
  const old = row({ date: '2025-12-10' });
  const [notice] = due('2026-03-01', [old]);
  const added = row({ date: '2025-11-10', amount: 30 });
  const next = due('2026-03-02', [added, old], { [notice.key]: '2026-03-01' });
  assert.deepStrictEqual(plain(next.map((n) => n.renewal.cents)), [3000]);
});

test('a first payment made today gets no notice unless its send is being retried', () => {
  const rows = [row({ date: '2026-03-10' })];
  assert.strictEqual(due('2026-03-10', rows).length, 0);
  const [ahead] = due('2026-03-05', rows);
  assert.strictEqual(due('2026-03-10', rows, { ['failed:' + ahead.key]: '2026-03-09' }).length, 1);
  assert.strictEqual(due('2026-03-11', rows).length, 0);
});

test('an amount may start at the decimal point', () => {
  assert.deepStrictEqual(plain(linesFrom(oneOff({ amount: '.99' }), oneOff({ amount: '$.50' }))
    .map((line) => line.cents)), [99, 50]);
});

test('a renewal already past is due only if its send failed, and only for a week', () => {
  const rows = [row({ date: '2025-12-10' })];
  const [notice] = due('2026-03-10', rows);
  const failed = { ['failed:' + notice.key]: '2026-03-10' };
  const dates = (today, records) => plain(due(today, rows, records).map((n) => n.renewal.date));
  assert.deepStrictEqual(dates('2026-03-11', {}), []);
  assert.deepStrictEqual(dates('2026-03-11', failed), ['2026-03-10']);
  assert.deepStrictEqual(dates('2026-03-18', failed), []);
});

test('the next renewal of the same line gets its own notice', () => {
  const rows = [row({ date: '2025-12-10' })];
  const [first] = due('2026-03-01', rows);
  const next = due('2026-04-01', rows, { [first.key]: '2026-03-01' });
  assert.deepStrictEqual(plain(next.map((n) => n.renewal.date)), ['2026-04-10']);
});

test('two identical lines each get a notice', () => {
  const notices = due('2026-03-01', [row(), row()]);
  assert.strictEqual(new Set(notices.map((n) => n.key)).size, 2);
});

// ---------------------------------------------------------------------------
// The sheet: setup, the form, the Summary tab and the reminder, run against
// in-memory stand-ins for the Google services.
// ---------------------------------------------------------------------------

const dayIn = (date, timeZone) => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date);

// The instant a day starts in a time zone, as Sheets holds a date cell.
function midnight(iso, timeZone) {
  const utc = Date.parse(iso + 'T00:00:00Z');
  for (let hours = -14; hours <= 14; hours += 0.25) {
    const at = new Date(utc + hours * 3600000);
    if (dayIn(at, timeZone) === iso && dayIn(new Date(at - 1), timeZone) !== iso) return at;
  }
  throw new Error('no midnight for ' + iso);
}

// As Sheets does: a leading apostrophe means text; otherwise a leading = + - @
// is read as a formula.
function entered(value) {
  if (typeof value !== 'string') return value;
  if (value.startsWith("'")) return value.slice(1);
  return /^[=+\-@]/.test(value) ? { formula: value } : value;
}

class FakeSheet {
  constructor(name) {
    this.name = name;
    this.rows = [];
    this.maxRows = 1000;
  }
  getName() { return this.name; }
  getMaxRows() { return this.maxRows; }
  insertRowsAfter(after, count) { this.maxRows += count; }
  setFrozenRows() {}
  clear() { this.rows = []; }
  getLastRow() {
    for (let i = this.rows.length; i > 0; i--) {
      if ((this.rows[i - 1] || []).some((v) => v !== '' && v !== undefined)) return i;
    }
    return 0;
  }
  appendRow(values) { this.rows[this.getLastRow()] = Array.from(values, entered); }
  getRange(row, column, numRows = 1, numColumns = 1) {
    assert.ok(row + numRows - 1 <= this.maxRows, 'range runs past the sheet');
    const each = (fn) => Array.from({ length: numRows }, (_, r) =>
      Array.from({ length: numColumns }, (_, c) => fn(row - 1 + r, column - 1 + c, r, c)));
    return {
      getValues: () => each((r, c) => (this.rows[r] || [])[c] ?? ''),
      setValues: (values) => {
        assert.strictEqual(values.length, numRows);
        values.forEach((line) => assert.strictEqual(line.length, numColumns));
        each((r, c, i, j) => { (this.rows[r] ||= [])[c] = entered(values[i][j]); });
      },
      setNumberFormat: () => {},
    };
  }
  text() {
    return Array.from(this.rows, (line) => Array.from(line || [], (v) => v ?? '').join(' | ').replace(/( \| )+$/, ''))
      .join('\n');
  }
}

function fakeGoogle({
  today = '2026-03-01', timeZone = 'America/Los_Angeles',
  owner = 'owner@example.com', editors = [], viewers = [],
} = {}) {
  const google = {
    today, me: 'owner@example.com', sheets: new Map(), properties: new Map(),
    triggers: [], mail: [], menus: [], dialogs: [], toasts: [], mailDown: false,
  };
  const user = (email) => ({ getEmail: () => email });
  const spreadsheet = {
    getSheetByName: (name) => google.sheets.get(name) || null,
    insertSheet: (name) => {
      const sheet = new FakeSheet(name);
      google.sheets.set(name, sheet);
      return sheet;
    },
    getSpreadsheetTimeZone: () => timeZone,
    getOwner: () => (owner === null ? null : user(owner)),
    getEditors: () => editors.map(user),
    getViewers: () => viewers.map(user),
    toast: (message) => google.toasts.push(message),
  };
  const ui = {
    createMenu: (name) => {
      const menu = { name, items: [] };
      const builder = {
        addItem: (label, fn) => { menu.items.push([label, fn]); return builder; },
        addToUi: () => google.menus.push(menu),
      };
      return builder;
    },
    showModalDialog: (output, title) => google.dialogs.push({ title, html: output.html }),
  };
  class Clock extends Date {
    constructor(...args) {
      if (args.length) super(...args);
      else super(midnight(google.today, timeZone).getTime() + 12 * 3600000);
    }
  }
  google.globals = {
    Date: Clock,
    Logger: { log: () => {} },
    SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet, getUi: () => ui, flush: () => {} },
    Utilities: {
      formatDate: (date, zone, format) => {
        assert.strictEqual(format, 'yyyy-MM-dd');
        return dayIn(date, zone);
      },
      parseDate: (iso, zone) => midnight(iso, zone),
    },
    HtmlService: {
      createHtmlOutput: (html) => {
        const output = { html, setWidth: () => output, setHeight: () => output };
        return output;
      },
    },
    ScriptApp: {
      // Like Google's, only the triggers of the member running the script.
      getProjectTriggers: () => google.triggers.filter((t) => t.user === google.me)
        .map((t) => ({ getHandlerFunction: () => t.handler })),
      newTrigger: (handler) => {
        const chain = {
          timeBased: () => chain, everyDays: () => chain, atHour: () => chain, inTimezone: () => chain,
          create: () => google.triggers.push({ handler, user: google.me }),
        };
        return chain;
      },
    },
    Session: { getEffectiveUser: () => user(google.me) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => google.properties.get(key) ?? null,
        setProperty: (key, value) => google.properties.set(key, value),
        deleteProperty: (key) => google.properties.delete(key),
        getProperties: () => Object.fromEntries(google.properties),
      }),
    },
    LockService: { getDocumentLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    MailApp: {
      sendEmail: (to, subject, body) => {
        if (google.mailDown) throw new Error('mail is down');
        google.mail.push({ to, subject, body });
      },
    },
  };
  google.app = load(google.globals);
  google.expenses = () => google.sheets.get('Expenses');
  google.summary = () => google.sheets.get('Summary').text();
  google.hand = (...rows) => rows.forEach((cells) => google.expenses().rows.push(cells));
  return google;
}

function ready(options) {
  const google = fakeGoogle(options);
  google.app.setup();
  return google;
}

function entry(over = {}) {
  return {
    date: '2026-01-10', item: 'Example hosting', type: 'subscription', amount: '10.00',
    billed: 'monthly', project: 'hive', paidBy: 'Ada', receipt: 'Ada', ...over,
  };
}

const HEADER = 'Date first paid | Item | Type | Amount (USD) | Seats | Billed | Project | Paid by | '
  + 'Receipt held by | Date ended | Notes';

test('setup makes both tabs, the menu and one daily trigger', () => {
  const google = ready();
  assert.strictEqual(google.expenses().text(), HEADER);
  assert.match(google.summary(), /Total spent so far \| 0/);
  assert.strictEqual(google.menus[0].name, 'Cost tracker');
  assert.deepStrictEqual(google.menus[0].items[0], ['Add an expense', 'showAddExpense']);
  assert.deepStrictEqual(google.triggers.map((t) => t.handler), ['dailyRun']);
});

test('running setup again keeps every line and adds no second trigger', () => {
  const google = ready();
  google.app.addExpense(entry());
  const before = google.expenses().text();
  google.app.setup();
  google.me = 'second@example.com';
  google.app.setup();
  assert.strictEqual(google.expenses().text(), before);
  assert.strictEqual(google.triggers.length, 1);
});

test('setup stops at a different header row and writes nothing over it', () => {
  const google = fakeGoogle();
  const sheet = new FakeSheet('Expenses');
  sheet.rows = [['Shopping', 'Cost'], ['milk', 2]];
  google.sheets.set('Expenses', sheet);
  assert.throws(() => google.app.setup(), /different header row/);
  assert.strictEqual(sheet.text(), 'Shopping | Cost\nmilk | 2');
  assert.strictEqual(google.sheets.has('Summary'), false);
  assert.strictEqual(google.triggers.length, 0);
});

test('setup fills the header of an empty Expenses tab', () => {
  const google = fakeGoogle();
  google.sheets.set('Expenses', new FakeSheet('Expenses'));
  google.app.setup();
  assert.strictEqual(google.expenses().text(), HEADER);
});

test('the form has a field for every column and its script parses', () => {
  const google = ready();
  google.app.showAddExpense();
  const { title, html } = google.dialogs[0];
  assert.strictEqual(title, 'Add an expense');
  for (const name of ['date', 'item', 'type', 'amount', 'seats', 'billed', 'project', 'paidBy',
    'receipt', 'ended', 'notes']) {
    assert.ok(html.includes(`name="${name}"`), name);
  }
  new vm.Script(/<script>([\s\S]*)<\/script>/.exec(html)[1]);
});

test('the form adds one line, on the day typed, whatever the time zone', () => {
  for (const timeZone of ['Pacific/Auckland', 'America/Los_Angeles', 'Europe/London']) {
    const google = ready({ timeZone });
    const result = google.app.addExpense(entry({ date: '2026-03-01', ended: '2026-04-01' }));
    assert.deepStrictEqual(plain(result), { ok: true, row: 2 });
    const cells = google.expenses().rows[1];
    assert.strictEqual(dayIn(cells[0], timeZone), '2026-03-01', timeZone);
    assert.strictEqual(dayIn(cells[9], timeZone), '2026-04-01', timeZone);
    assert.strictEqual(cells[3], 10);
    assert.match(google.summary(), /Total spent so far \| 10\n/);
  }
});

test('the form refuses a missing or invalid field, names it and adds nothing', () => {
  const google = ready();
  const result = google.app.addExpense(entry({ date: '', amount: '1,5', project: '' }));
  assert.strictEqual(result.ok, false);
  assert.deepStrictEqual(plain(result.errors.map((e) => e.field)), ['date', 'amount', 'project']);
  assert.match(result.errors[0].message, /^Date first paid/);
  assert.strictEqual(google.expenses().getLastRow(), 1);
});

test('a blank receipt holder means whoever paid', () => {
  const google = ready();
  google.app.addExpense(entry({ receipt: '' }));
  assert.strictEqual(google.expenses().rows[1][8], 'Ada');
});

test('text that looks like a formula is kept as text on both tabs', () => {
  const google = ready();
  google.app.addExpense(entry({
    item: '=HYPERLINK("http://example.com")', paidBy: '+Ada', receipt: '-Ada', notes: '@everyone',
  }));
  const cells = google.expenses().rows[1];
  assert.deepStrictEqual([cells[1], cells[7], cells[8], cells[10]],
    ['=HYPERLINK("http://example.com")', '+Ada', '-Ada', '@everyone']);
  const all = [...google.expenses().rows, ...google.sheets.get('Summary').rows].flat();
  assert.deepStrictEqual(all.filter((v) => v && v.formula), []);
  assert.match(google.summary(), /\+Ada \| /);
});

test('the Summary tab shows totals, projects, people, months and renewals', () => {
  const google = ready();
  google.app.addExpense(entry());
  google.app.addExpense(entry({
    item: 'Example domain', type: 'one-off', billed: '', amount: '7.25', project: 'studio-wide',
    paidBy: 'Grace', date: '2026-02-03',
  }));
  const text = google.summary();
  assert.match(text, /Total spent so far \| 27.25\n/);
  assert.match(text, /Current monthly running cost \| 10\n/);
  assert.match(text, /2026-03-10 \| 9 \| Example hosting \| hive \| Ada \| 10\n/);
  assert.match(text, /hive \| 20 \| 10\n/);
  assert.match(text, /studio-wide \| 7.25 \| 0\n/);
  assert.match(text, /Grace \| 7.25\n/);
  assert.match(text, /2026-01 \| 10\n2026-02 \| 17.25\n2026-03 \| 0/);
});

test('an unreadable line is listed with its row number, and clears once fixed', () => {
  const google = ready();
  google.hand(row(), row({ item: 'Broken', amount: 'lots' }));
  google.app.refreshSummary();
  assert.match(google.summary(), /could not be read/);
  assert.match(google.summary(), /\n3 \| Broken \| Amount \(USD\) must/);
  assert.match(google.summary(), /Total spent so far \| 20\n/);
  const longer = google.sheets.get('Summary').rows.length;
  google.expenses().rows.length = 2;
  google.app.refreshSummary();
  assert.doesNotMatch(google.summary(), /Broken|could not be read/);
  assert.ok(google.sheets.get('Summary').rows.length < longer);
});

test('date cells typed into the sheet are read as that calendar day', () => {
  for (const timeZone of ['Pacific/Auckland', 'America/Los_Angeles']) {
    const google = ready({ timeZone });
    google.hand(row({ date: midnight('2026-03-01', timeZone), ended: midnight('2026-03-02', timeZone) }));
    google.app.refreshSummary();
    assert.match(google.summary(), /Total spent so far \| 10\n/, timeZone);
    assert.match(google.summary(), /2026-03 \| 10/, timeZone);
  }
});

test('the Summary tab says so rather than show totals from rearranged columns', () => {
  const google = ready();
  google.expenses().rows[0][1] = 'Thing';
  google.app.refreshSummary();
  assert.match(google.summary(), /different header row/);
  assert.doesNotMatch(google.summary(), /Total spent/);
  assert.strictEqual(google.app.addExpense(entry()).ok, false);
  assert.strictEqual(google.expenses().getLastRow(), 1);
});

test('editing Expenses rewrites the Summary tab, editing elsewhere does not', () => {
  const google = ready();
  google.hand(row());
  const edit = (name) => google.app.onEdit({ range: { getSheet: () => ({ getName: () => name }) } });
  edit('Sheet1');
  assert.match(google.summary(), /Total spent so far \| 0\n/);
  edit('Expenses');
  assert.match(google.summary(), /Total spent so far \| 20\n/);
});

const dueSoon = () => entry({ item: 'Example hosting', date: '2026-02-10' });

test('a due renewal is emailed once to everyone the sheet is shared with', () => {
  const google = ready({
    editors: ['owner@example.com', 'grace@example.com'],
    viewers: ['', 'Grace@example.com', 'linus@example.com'],
  });
  google.app.addExpense(dueSoon());
  google.app.dailyRun();
  google.app.dailyRun();
  assert.strictEqual(google.mail.length, 1);
  assert.strictEqual(google.mail[0].to, 'owner@example.com,grace@example.com,linus@example.com');
  assert.match(google.mail[0].subject, /Example hosting/);
  assert.match(google.mail[0].subject, /2026-03-10/);
  assert.match(google.mail[0].body, /\$10\.00/);
});

test('a failed send is tried again the next day', () => {
  const google = ready();
  google.app.addExpense(dueSoon());
  google.mailDown = true;
  assert.throws(() => google.app.dailyRun(), /mail is down/);
  google.mailDown = false;
  google.today = '2026-03-02';
  google.app.dailyRun();
  google.app.dailyRun();
  assert.strictEqual(google.mail.length, 1);
});

test('a send that fails on the renewal day is tried again the day after', () => {
  const google = ready();
  google.app.addExpense(dueSoon());
  google.today = '2026-03-10';
  google.mailDown = true;
  assert.throws(() => google.app.dailyRun(), /mail is down/);
  google.mailDown = false;
  google.today = '2026-03-11';
  google.app.dailyRun();
  google.app.dailyRun();
  assert.strictEqual(google.mail.length, 1);
  assert.deepStrictEqual([...google.properties.keys()].filter((k) => k.startsWith('failed:')), []);
});

test('with nobody to send to, nothing is sent or remembered', () => {
  const google = ready({ owner: null });
  google.app.addExpense(dueSoon());
  google.app.dailyRun();
  assert.strictEqual(google.mail.length, 0);
  assert.deepStrictEqual([...google.properties.keys()].filter((k) => k.startsWith('notice|')), []);
});

test('sending from the menu says how many went, and old records are cleared later', () => {
  const google = ready();
  google.app.addExpense(dueSoon());
  google.app.sendRemindersNow();
  assert.match(google.toasts[0], /^1 reminder/);
  google.today = '2026-03-18';
  google.app.dailyRun();
  assert.deepStrictEqual([...google.properties.keys()].filter((k) => k.startsWith('notice|')), []);
});

test('submitting the form adds the line, leaving out fields its type does not use', () => {
  const google = ready();
  google.app.showAddExpense();
  const script = /<script>([\s\S]*)<\/script>/.exec(google.dialogs[0].html)[1];

  const listeners = {};
  const field = (name, value = '') => ({ name, value, disabled: false, validity: { badInput: false } });
  const fields = Object.entries({
    date: '2026-02-10', item: 'Example domain', type: 'one-off', amount: '12', seats: '',
    billed: 'monthly', project: 'hive', paidBy: 'Ada', receipt: '', ended: '', notes: '',
  }).map(([name, value]) => field(name, value));
  Object.assign(fields, Object.fromEntries(fields.map((f) => [f.name, f])));
  fields.type.addEventListener = (event, fn) => { listeners[event] = fn; };
  const nodes = {
    form: { elements: fields, reset: () => {}, addEventListener: (event, fn) => { listeners[event] = fn; } },
    add: { disabled: false },
    message: { textContent: '' },
  };
  const run = {
    withSuccessHandler(fn) { this.done = fn; return this; },
    withFailureHandler() { return this; },
    addExpense(sent) { this.done(google.app.addExpense(sent)); },
  };
  vm.runInNewContext(script, {
    document: { getElementById: (id) => nodes[id] }, google: { script: { run } },
  });

  listeners.change();
  listeners.submit({ preventDefault: () => {} });
  assert.strictEqual(nodes.message.textContent, 'Added on row 2 of Expenses.');
  assert.strictEqual(google.expenses().rows[1][1], 'Example domain');
});
