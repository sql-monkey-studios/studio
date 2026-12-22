/** @OnlyCurrentDoc */
// SQL Monkey Studios cost tracker. Setup and use: docs/cost-tracker.md.
// Paste this whole file into the sheet's script editor. Run setup() once.

var EXPENSES = 'Expenses';
var SUMMARY = 'Summary';
var DAILY = 'dailyRun';

// Run this once from the script editor. Running it again changes no expense line.
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(EXPENSES);
  if (sheet && sheet.getLastRow() > 0) {
    var fault = headerFault_(sheet);
    if (fault) throw new Error(fault);
  } else {
    createExpenses_(sheet || ss.insertSheet(EXPENSES));
  }
  if (!ss.getSheetByName(SUMMARY)) ss.insertSheet(SUMMARY);
  installDailyTrigger_(ss);
  try {
    onOpen();
  } catch (error) {
    Logger.log('Reload the spreadsheet to see the Cost tracker menu. ' + error.message);
  }
  refreshSummary();
}

var TYPES = ['subscription', 'one-off', 'per-seat'];
var BILLING = ['monthly', 'yearly'];
var PROJECTS = ['pickfight', 'derelict', 'match3', 'hive', 'studio-wide'];

// The Expenses columns, in order.
var COLUMNS = [
  { key: 'date', label: 'Date first paid' },
  { key: 'item', label: 'Item' },
  { key: 'type', label: 'Type' },
  { key: 'amount', label: 'Amount (USD)' },
  { key: 'seats', label: 'Seats' },
  { key: 'billed', label: 'Billed' },
  { key: 'project', label: 'Project' },
  { key: 'paidBy', label: 'Paid by' },
  { key: 'receipt', label: 'Receipt held by' },
  { key: 'ended', label: 'Date ended' },
  { key: 'notes', label: 'Notes' },
];

// ---------------------------------------------------------------------------
// Logic: plain arrays and a `today` in, plain values out. Dates are
// 'yyyy-MM-dd' strings, money is whole cents.
// ---------------------------------------------------------------------------

function text_(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function pad_(number) {
  return (number < 10 ? '0' : '') + number;
}

function isoFromUtc_(time) {
  var date = new Date(time);
  return date.getUTCFullYear() + '-' + pad_(date.getUTCMonth() + 1) + '-' + pad_(date.getUTCDate());
}

function utc_(iso) {
  var parts = iso.split('-');
  return Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
}

// A real calendar day written yyyy-MM-dd. Years are bounded so a typo such as
// 0026 is reported instead of counted as two thousand years of payments.
function isDate_(value) {
  return /^(20\d\d)-\d\d-\d\d$/.test(value) && isoFromUtc_(utc_(value)) === value;
}

function addDays_(iso, days) {
  return isoFromUtc_(utc_(iso) + days * 86400000);
}

function daysBetween_(from, to) {
  return Math.round((utc_(to) - utc_(from)) / 86400000);
}

// Steps from the first date, keeping its day of the month where the month has it.
function addMonths_(iso, months) {
  var parts = iso.split('-');
  var index = Number(parts[1]) - 1 + months;
  var year = Number(parts[0]) + Math.floor(index / 12);
  var month = index % 12;
  var lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return year + '-' + pad_(month + 1) + '-' + pad_(Math.min(Number(parts[2]), lastDay));
}

// Cents, or null when the value is not a positive amount with at most two decimals.
function cents_(value) {
  var number = value;
  if (typeof value !== 'number') {
    var typed = text_(value);
    if (!/^\$?\s*((\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?|\.\d{1,2})$/.test(typed)) return null;
    number = Number(typed.replace(/[$,\s]/g, ''));
  }
  var cents = Math.round(number * 100);
  if (!isFinite(number) || cents <= 0 || Math.abs(number * 100 - cents) > 1e-6) return null;
  return cents;
}

// Checks one line. `cells` are in COLUMNS order. Returns every fault found, each
// naming its column, so the form and the Summary tab say the same thing.
function readLine_(cells) {
  var raw = {};
  COLUMNS.forEach(function (column, i) { raw[column.key] = text_(cells[i]); });
  var errors = [];
  function fail(key, rule) {
    var label = COLUMNS.filter(function (column) { return column.key === key; })[0].label;
    errors.push({ field: key, message: label + ' ' + rule });
  }
  function pick(key, allowed) {
    var value = raw[key].toLowerCase();
    if (allowed.indexOf(value) < 0) fail(key, 'must be one of: ' + allowed.join(', '));
    return value;
  }

  var line = {
    date: raw.date, item: raw.item, seats: '', billed: '', paidBy: raw.paidBy,
    receipt: raw.receipt, ended: raw.ended, notes: raw.notes,
  };

  if (!isDate_(raw.date)) fail('date', 'must be a real date (yyyy-mm-dd)');
  if (!raw.item) fail('item', 'is required');
  line.type = pick('type', TYPES);
  line.cents = cents_(cells[3]);
  if (line.cents === null) fail('amount', 'must be a dollar amount above zero, with at most two decimals');

  if (line.type === 'per-seat') {
    if (/^[1-9]\d*$/.test(raw.seats)) line.seats = Number(raw.seats);
    else fail('seats', 'must be a whole number of 1 or more for a per-seat line');
  } else if (raw.seats && TYPES.indexOf(line.type) >= 0) {
    fail('seats', 'must be empty unless the type is per-seat');
  }

  if (line.type === 'subscription' || line.type === 'per-seat') {
    line.billed = pick('billed', BILLING);
  } else if (line.type === 'one-off') {
    if (raw.billed) fail('billed', 'must be empty for a one-off');
    if (raw.ended) fail('ended', 'must be empty for a one-off');
  }

  line.project = pick('project', PROJECTS);
  if (!raw.paidBy) fail('paidBy', 'is required');

  if (raw.ended && line.type !== 'one-off') {
    if (!isDate_(raw.ended)) fail('ended', 'must be a real date (yyyy-mm-dd) or empty');
    else if (isDate_(raw.date) && raw.ended < raw.date) fail('ended', 'must not be before the date first paid');
  }

  return { line: line, errors: errors };
}

// `rows` are the Expenses rows below the header.
function readRows_(rows) {
  var lines = [];
  var problems = [];
  rows.forEach(function (cells, i) {
    var used = COLUMNS.some(function (column, c) { return text_(cells[c]) !== ''; });
    if (!used) return;
    var read = readLine_(cells);
    if (read.errors.length) {
      var reason = read.errors.map(function (error) { return error.message; }).join('; ');
      problems.push({ row: i + 2, item: text_(cells[1]), reason: reason });
    } else {
      read.line.row = i + 2;
      lines.push(read.line);
    }
  });
  return { lines: lines, problems: problems };
}

// Every payment date of a line, from the first one to `through` inclusive.
function paymentDates_(line, through) {
  var step = line.billed === 'monthly' ? 1 : line.billed === 'yearly' ? 12 : 0;
  var dates = [];
  var date = line.date;
  for (var n = 1; date <= through && !(line.ended && date >= line.ended); n++) {
    dates.push(date);
    if (!step) break;
    date = addMonths_(line.date, n * step);
  }
  return dates;
}

var RENEWAL_LIST_DAYS = 30;
var NOTICE_DAYS = 14;

// What one payment of a line costs.
function paymentCents_(line) {
  return line.cents * (line.seats || 1);
}

// Twelve times a line's monthly cost, so yearly lines add up in whole cents.
function yearlyCents_(line, today) {
  var running = line.billed && line.date <= today && !(line.ended && today >= line.ended);
  if (!running) return 0;
  return paymentCents_(line) * (line.billed === 'monthly' ? 12 : 1);
}

function summarize_(lines, today) {
  var totalCents = 0;
  var yearly = 0;
  var byMonth = {};
  var byProject = {};
  var byPerson = {};
  PROJECTS.forEach(function (project) {
    byProject[project] = { totalCents: 0, yearly: 0 };
  });

  lines.forEach(function (line) {
    var cents = paymentCents_(line);
    var running = yearlyCents_(line, today);
    yearly += running;
    byProject[line.project].yearly += running;
    paymentDates_(line, today).forEach(function (date) {
      var month = date.slice(0, 7);
      var name = line.paidBy.toLowerCase();
      totalCents += cents;
      byMonth[month] = (byMonth[month] || 0) + cents;
      byProject[line.project].totalCents += cents;
      if (!byPerson['$' + name]) byPerson['$' + name] = { name: line.paidBy, cents: 0 };
      byPerson['$' + name].cents += cents;
    });
  });

  var months = [];
  var first = Object.keys(byMonth).sort()[0];
  if (first) {
    for (var date = first + '-01'; date <= today; date = addMonths_(date, 1)) {
      months.push({ month: date.slice(0, 7), cents: byMonth[date.slice(0, 7)] || 0 });
    }
  }

  return {
    totalCents: totalCents,
    monthlyCents: Math.round(yearly / 12),
    months: months,
    projects: PROJECTS.map(function (project) {
      return {
        project: project,
        totalCents: byProject[project].totalCents,
        monthlyCents: Math.round(byProject[project].yearly / 12),
      };
    }),
    people: Object.keys(byPerson).sort().map(function (name) { return byPerson[name]; }),
    renewals: renewals_(lines, today, RENEWAL_LIST_DAYS),
  };
}

// Payments of subscription and per-seat lines due from today to `days` ahead. A
// first payment dated today is one just made, not a renewal; a first payment
// still ahead is listed. A one-off never renews.
function renewals_(lines, today, days) {
  var found = [];
  var through = addDays_(today, days);
  lines.forEach(function (line) {
    if (!line.billed) return;
    paymentDates_(line, through).forEach(function (date) {
      if (date < today || (date === today && date === line.date)) return;
      found.push({
        date: date,
        daysAway: daysBetween_(today, date),
        row: line.row,
        item: line.item,
        project: line.project,
        paidBy: line.paidBy,
        billed: line.billed,
        first: line.date,
        cents: paymentCents_(line),
      });
    });
  });
  return found.sort(function (a, b) {
    return a.date < b.date ? -1 : a.date > b.date ? 1 : a.row - b.row;
  });
}

// How long after its date a notice whose send failed is still tried.
var RETRY_DAYS = 7;

// The renewals to email now. A notice is keyed by what the line says, not by
// its row number, so sorting or inserting rows neither sends one again nor hides
// another line's. Two lines that agree on all of it get one notice each.
// `records` holds the keys already emailed, and 'failed:' keys for sends to try
// again, even once the renewal date has passed.
function dueNotices_(lines, today, records) {
  var seen = {};
  var from = addDays_(today, -RETRY_DAYS);
  return renewals_(lines, from, NOTICE_DAYS + RETRY_DAYS).map(function (renewal) {
    var key = 'notice|' + renewal.date + '|' + JSON.stringify([
      renewal.item.toLowerCase(), renewal.project, renewal.paidBy.toLowerCase(),
      renewal.first, renewal.billed, renewal.cents,
    ]);
    seen[key] = (seen[key] || 0) + 1;
    return { key: seen[key] > 1 ? key + '|' + seen[key] : key, renewal: renewal };
  }).filter(function (notice) {
    var renewal = notice.renewal;
    if (records[notice.key]) return false;
    if (records['failed:' + notice.key]) return true;
    // A first payment made today is one just made, not a renewal.
    return renewal.date > today || (renewal.date === today && renewal.date !== renewal.first);
  });
}

// The Summary tab as rows of strings, numbers and { usd: cents }.
function summaryRows_(summary, problems, today) {
  function usd(cents) { return { usd: cents }; }
  var rows = [
    ['Studio costs as of', today],
    ['Total spent so far', usd(summary.totalCents)],
    ['Current monthly running cost', usd(summary.monthlyCents)],
  ];
  function section(title, header, body) {
    rows.push([], [title]);
    if (body.length) rows.push.apply(rows, [header].concat(body));
    else rows.push(['None']);
  }
  if (problems.length) {
    section('Lines that could not be read (left out of every total)', ['Row', 'Item', 'Why'],
      problems.map(function (p) { return [p.row, p.item, p.reason]; }));
  }
  section('Renewals in the next ' + RENEWAL_LIST_DAYS + ' days',
    ['Date', 'Days away', 'Item', 'Project', 'Paid by', 'Amount'],
    summary.renewals.map(function (r) {
      return [r.date, r.daysAway, r.item, r.project, r.paidBy, usd(r.cents)];
    }));
  section('By project', ['Project', 'Total spent', 'Monthly cost'],
    summary.projects.map(function (p) {
      return [p.project, usd(p.totalCents), usd(p.monthlyCents)];
    }));
  section('Paid by person', ['Paid by', 'Total paid'],
    summary.people.map(function (p) { return [p.name, usd(p.cents)]; }));
  section('Spend by month', ['Month', 'Spent'],
    summary.months.map(function (m) { return [m.month, usd(m.cents)]; }));
  return rows;
}

function dollars_(cents) {
  return '$' + (cents / 100).toFixed(2);
}

function noticeMail_(renewal) {
  var item = renewal.item.replace(/\s+/g, ' ');
  return {
    // Mail refuses an over-long subject; the body carries the whole name.
    subject: 'Cost tracker: ' + item.slice(0, 150) + ' is due ' + renewal.date,
    body: [
      item + ' (' + renewal.project + ') is due on ' + renewal.date + '.',
      'Amount: ' + dollars_(renewal.cents) + (renewal.billed ? ', billed ' + renewal.billed : ''),
      'Paid by: ' + renewal.paidBy,
      '',
      'If it is being cancelled, put the end date on its line on the Expenses tab.',
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// The sheet.
// ---------------------------------------------------------------------------

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Cost tracker')
    .addItem('Add an expense', 'showAddExpense')
    .addItem('Refresh summary', 'refreshSummary')
    .addItem('Send due reminders now', 'sendRemindersNow')
    .addToUi();
}

// Google calls this for edits, not for deleted rows; the daily run covers those.
function onEdit(e) {
  if (e && e.range.getSheet().getName() === EXPENSES) refreshSummary();
}

function withLock_(work) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(30000);
  try {
    var result = work();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

// Stops Sheets reading anyone's words as a formula, number or date.
function asText_(value) {
  return value === '' ? '' : "'" + value;
}

function headerFault_(sheet) {
  if (!sheet) return 'There is no Expenses tab. Run setup() in the script editor.';
  var header = sheet.getRange(1, 1, 1, COLUMNS.length).getValues()[0];
  var labels = COLUMNS.map(function (column) { return column.label; });
  var same = labels.every(function (label, i) { return text_(header[i]) === label; });
  return same ? '' : 'The Expenses tab has a different header row, so nothing was changed in it. '
    + 'Its first row must read: ' + labels.join(', ') + '. Fix or rename that tab and try again.';
}

function createExpenses_(sheet) {
  sheet.getRange(1, 1, 1, COLUMNS.length)
    .setValues([COLUMNS.map(function (column) { return column.label; })]);
  sheet.setFrozenRows(1);
  COLUMNS.forEach(function (column, i) {
    var format = column.key === 'date' || column.key === 'ended' ? 'yyyy-mm-dd'
      : column.key === 'amount' ? '#,##0.00' : '';
    if (format) sheet.getRange(2, i + 1, sheet.getMaxRows() - 1, 1).setNumberFormat(format);
  });
}

// Google shows each member only their own triggers, so who set the daily one up
// is remembered: a second member running setup() must not add another.
function installDailyTrigger_(ss) {
  var mine = ScriptApp.getProjectTriggers().some(function (trigger) {
    return trigger.getHandlerFunction() === DAILY;
  });
  if (mine) return;
  var properties = PropertiesService.getScriptProperties();
  var me = Session.getEffectiveUser().getEmail();
  var owner = properties.getProperty('dailyTriggerOwner');
  if (owner && owner !== me) {
    Logger.log('Another member already set up the daily run, so none was added.');
    return;
  }
  ScriptApp.newTrigger(DAILY).timeBased().everyDays(1).atHour(8)
    .inTimezone(ss.getSpreadsheetTimeZone()).create();
  properties.setProperty('dailyTriggerOwner', me);
}

// Calendar days are taken in the spreadsheet's time zone, never the script's.
function day_(date, ss) {
  return Utilities.formatDate(date, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
}

function readExpenses_(ss) {
  var sheet = ss.getSheetByName(EXPENSES);
  var fault = headerFault_(sheet);
  if (fault) throw new Error(fault);
  var last = sheet.getLastRow();
  var rows = last > 1 ? sheet.getRange(2, 1, last - 1, COLUMNS.length).getValues() : [];
  return readRows_(rows.map(function (cells) {
    return cells.map(function (value) {
      return Object.prototype.toString.call(value) === '[object Date]' ? day_(value, ss) : value;
    });
  }));
}

function showAddExpense() {
  var output = HtmlService.createHtmlOutput(dialogHtml_()).setWidth(420).setHeight(600);
  SpreadsheetApp.getUi().showModalDialog(output, 'Add an expense');
}

// Called by the form. `form` holds what was typed, keyed as COLUMNS.
function addExpense(form) {
  var result = withLock_(function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(EXPENSES);
    var fault = headerFault_(sheet);
    if (fault) return { ok: false, errors: [{ field: '', message: fault }] };

    var typed = {};
    COLUMNS.forEach(function (column) { typed[column.key] = text_(form && form[column.key]); });
    typed.receipt = typed.receipt || typed.paidBy;
    var read = readLine_(COLUMNS.map(function (column) { return typed[column.key]; }));
    if (read.errors.length) return { ok: false, errors: read.errors };

    var line = read.line;
    function dateCell(iso) {
      return iso ? Utilities.parseDate(iso, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd') : '';
    }
    sheet.appendRow([
      dateCell(line.date), asText_(line.item), line.type, line.cents / 100, line.seats, line.billed,
      line.project, asText_(line.paidBy), asText_(line.receipt), dateCell(line.ended),
      asText_(line.notes),
    ]);
    return { ok: true, row: sheet.getLastRow() };
  });
  // The line is in by now: a failure here must not invite adding it twice.
  if (result.ok) {
    try {
      refreshSummary();
    } catch (error) {
      Logger.log('The Summary tab could not be refreshed: ' + error.message);
    }
  }
  return result;
}

function refreshSummary() {
  withLock_(function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var fault = headerFault_(ss.getSheetByName(EXPENSES));
    var rows = [[fault]];
    if (!fault) {
      var read = readExpenses_(ss);
      var today = day_(new Date(), ss);
      rows = summaryRows_(summarize_(read.lines, today), read.problems, today);
    }
    writeSummary_(ss.getSheetByName(SUMMARY) || ss.insertSheet(SUMMARY), rows);
  });
}

// Replaces the whole tab, so a shorter summary leaves nothing behind.
function writeSummary_(sheet, rows) {
  var width = rows.reduce(function (most, row) { return Math.max(most, row.length); }, 1);
  var money = [];
  var values = rows.map(function (row, r) {
    var line = [];
    for (var i = 0; i < width; i++) {
      var cell = i < row.length ? row[i] : '';
      if (typeof cell === 'object') {
        money.push([r + 1, i + 1]);
        line.push(cell.usd / 100);
      } else {
        line.push(typeof cell === 'number' ? cell : asText_(cell));
      }
    }
    return line;
  });
  sheet.clear();
  if (values.length > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), values.length - sheet.getMaxRows());
  }
  sheet.getRange(1, 1, values.length, width).setValues(values);
  money.forEach(function (at) {
    sheet.getRange(at[0], at[1]).setNumberFormat('$#,##0.00');
  });
}

// Everyone the sheet is shared with, once each.
function recipients_(ss) {
  var seen = {};
  return [ss.getOwner()].concat(ss.getEditors(), ss.getViewers())
    .map(function (user) { return user ? text_(user.getEmail()) : ''; })
    .filter(function (email) {
      var key = '$' + email.toLowerCase();
      if (!email || seen[key]) return false;
      seen[key] = true;
      return true;
    });
}

// Emails each renewal that is due a notice and returns how many went. One that
// fails stays unrecorded, so the next run tries it again.
function sendReminders_() {
  return withLock_(function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var lines = readExpenses_(ss).lines;
    var recipients = recipients_(ss);
    if (!recipients.length) return 0;

    var today = day_(new Date(), ss);
    var properties = PropertiesService.getScriptProperties();
    var sent = properties.getProperties();
    var oldest = addDays_(today, -RETRY_DAYS);
    Object.keys(sent).forEach(function (key) {
      if (/^(failed:)?notice\|/.test(key) && key.split('|')[1] < oldest) properties.deleteProperty(key);
    });

    var count = 0;
    var failures = [];
    dueNotices_(lines, today, sent).forEach(function (notice) {
      var mail = noticeMail_(notice.renewal);
      try {
        MailApp.sendEmail(recipients.join(','), mail.subject, mail.body);
      } catch (error) {
        properties.setProperty('failed:' + notice.key, today);
        failures.push(error.message);
        return;
      }
      properties.setProperty(notice.key, today);
      properties.deleteProperty('failed:' + notice.key);
      count++;
    });
    if (failures.length) {
      throw new Error(failures.length + ' renewal notice(s) not sent, to be tried again: ' + failures[0]);
    }
    return count;
  });
}

function sendRemindersNow() {
  var count = sendReminders_();
  SpreadsheetApp.getActiveSpreadsheet().toast(count + ' reminder email(s) sent.');
}

// The daily trigger.
function dailyRun() {
  try {
    refreshSummary();
  } finally {
    sendReminders_();
  }
}

// The form. Built only from the fixed lists above: nothing anyone typed goes
// into this string.
function dialogHtml_() {
  function options(values) {
    return '<option value="">Choose...</option>' + values.map(function (value) {
      return '<option>' + value + '</option>';
    }).join('');
  }
  return [
    '<!DOCTYPE html>',
    '<style>',
    '  body { font: 13px Arial, sans-serif; }',
    '  label { display: block; margin-bottom: 8px; }',
    '  input, select { display: block; box-sizing: border-box; width: 100%; margin-top: 2px; }',
    '  #message { white-space: pre-line; }',
    '</style>',
    '<form id="form" novalidate>',
    '<label>Date first paid<input type="date" name="date"></label>',
    '<label>Item<input type="text" name="item"></label>',
    '<label>Type<select name="type">' + options(TYPES) + '</select></label>',
    '<label>Amount in USD (per seat, if per-seat)<input type="text" name="amount" inputmode="decimal"></label>',
    '<label>Seats (per-seat only)<input type="text" name="seats" inputmode="numeric"></label>',
    '<label>Billed (subscription and per-seat)<select name="billed">' + options(BILLING) + '</select></label>',
    '<label>Project<select name="project">' + options(PROJECTS) + '</select></label>',
    '<label>Paid by<input type="text" name="paidBy"></label>',
    '<label>Receipt held by (blank: whoever paid)<input type="text" name="receipt"></label>',
    '<label>Date ended (only if already cancelled)<input type="date" name="ended"></label>',
    '<label>Notes<input type="text" name="notes"></label>',
    '<button id="add" type="submit">Add</button>',
    '</form>',
    '<p id="message" role="status"></p>',
    '<script>',
    'var form = document.getElementById("form");',
    'var button = document.getElementById("add");',
    'function show(text) { document.getElementById("message").textContent = text; }',
    'function sync() {',
    '  var type = form.elements.type.value;',
    '  form.elements.seats.disabled = type !== "" && type !== "per-seat";',
    '  form.elements.billed.disabled = form.elements.ended.disabled = type === "one-off";',
    '}',
    'function done(result) {',
    '  button.disabled = false;',
    '  if (!result.ok) {',
    '    show(result.errors.map(function (error) { return error.message; }).join("\\n"));',
    '    return;',
    '  }',
    '  form.reset();',
    '  sync();',
    '  show("Added on row " + result.row + " of Expenses.");',
    '}',
    'function failed(error) {',
    '  button.disabled = false;',
    '  show("Something went wrong: " + error.message + " Check the Expenses tab before trying again.");',
    '}',
    'form.elements.type.addEventListener("change", sync);',
    'form.addEventListener("submit", function (event) {',
    '  event.preventDefault();',
    '  var entry = {};',
    '  Array.prototype.forEach.call(form.elements, function (field) {',
    '    if (!field.name || field.disabled) return;',
    '    // A half-typed date reads as empty; send it as invalid instead.',
    '    entry[field.name] = field.validity.badInput ? "invalid" : field.value;',
    '  });',
    '  button.disabled = true;',
    '  show("Adding...");',
    '  google.script.run.withSuccessHandler(done).withFailureHandler(failed).addExpense(entry);',
    '});',
    '</script>',
  ].join('\n');
}
