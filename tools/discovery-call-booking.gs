/**
 * Mery Creative Journey — discovery call bookings (Google Apps Script)
 *
 * Runs inside Mery's own Google account (merycreativejourney@gmail.com). It:
 *   1. tells the booking page which times are free (her set hours, minus anything already in her Google Calendar)
 *   2. puts each booking in her Google Calendar, with a Google Meet link, and invites the client
 *   3. emails the client a confirmation, and emails Mery the booking with all the answers
 *   4. logs every booking and every contact message in a Google Sheet ("Discovery call bookings")
 *
 * Setup is in tools/discovery-call-setup.md.
 */

var CONFIG = {
  // Mery's available times, UAE time. 0 = Sunday … 6 = Saturday.
  // Each range is start–end; the last call starts SLOT_MINUTES before the end.
  AVAILABILITY: {
    2: [['19:00', '21:00']],   // Tuesday 7–9pm
    4: [['19:00', '21:00']],   // Thursday 7–9pm
    6: [['11:00', '12:30']]    // Saturday 11am–12:30pm
  },
  SLOT_MINUTES: 30,
  MIN_NOTICE_HOURS: 12,       // nobody can book a call starting sooner than this
  DAYS_AHEAD: 60,             // how far ahead people can book
  TIMEZONE: 'Asia/Dubai',
  UAE_OFFSET_HOURS: 4,        // the UAE has no daylight saving

  CALENDAR_ID: 'primary',
  EVENT_TITLE: 'Discovery call',
  OWNER_NAME: 'Mery',
  OWNER_EMAIL: '',            // empty = the Google account this script runs as
  SENDER_NAME: 'Mery Creative Journey',
  MEET_LINK: '',              // only used if the "Google Calendar API" service is not added
  SHEET_NAME: 'Discovery call bookings',
  SITE: 'https://paintingsuae.com/discovery-call/'
};

/* ---------- Web app entry points ---------- */

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) || 'slots';
  if (action === 'slots') return json_({ ok: true, slots: freeSlots_() });
  return json_({ ok: true, service: 'discovery-call' });
}

function doPost(e) {
  var data;
  try { data = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad_request' }); }
  if (data.company) return json_({ ok: true }); // spam trap filled in: pretend it worked
  try {
    if (data.action === 'book') return json_(book_(data));
    if (data.action === 'contact') return json_(contact_(data));
  } catch (err) {
    console.error(err);
    notifyOwnerOfError_(err, data);
    return json_({ ok: false, error: 'server_error' });
  }
  return json_({ ok: false, error: 'unknown_action' });
}

/* ---------- Free times ---------- */

function candidateSlots_() {
  var out = [], now = Date.now(), earliest = now + CONFIG.MIN_NOTICE_HOURS * 3600e3;
  var u = new Date(now + CONFIG.UAE_OFFSET_HOURS * 3600e3);
  for (var i = 0; i <= CONFIG.DAYS_AHEAD; i++) {
    var day = new Date(Date.UTC(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate() + i));
    var ranges = CONFIG.AVAILABILITY[day.getUTCDay()] || [];
    ranges.forEach(function (r) {
      var a = r[0].split(':').map(Number), b = r[1].split(':').map(Number);
      for (var m = a[0] * 60 + a[1]; m + CONFIG.SLOT_MINUTES <= b[0] * 60 + b[1]; m += CONFIG.SLOT_MINUTES) {
        var start = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(),
          Math.floor(m / 60) - CONFIG.UAE_OFFSET_HOURS, m % 60));
        if (start.getTime() >= earliest) out.push(start);
      }
    });
  }
  return out;
}

function busyTimes_(from, to) {
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID) || CalendarApp.getDefaultCalendar();
  return cal.getEvents(from, to).filter(function (ev) {
    if (ev.isAllDayEvent()) return false; // all-day reminders don't block; add a timed event to block time
    try { if (ev.getMyStatus() === CalendarApp.GuestStatus.NO) return false; } catch (e) {}
    return true;
  }).map(function (ev) { return [ev.getStartTime().getTime(), ev.getEndTime().getTime()]; });
}

function freeSlots_() {
  var slots = candidateSlots_();
  if (!slots.length) return [];
  var len = CONFIG.SLOT_MINUTES * 60e3;
  var busy = busyTimes_(slots[0], new Date(slots[slots.length - 1].getTime() + len));
  return slots.filter(function (s) {
    var a = s.getTime(), b = a + len;
    return !busy.some(function (x) { return a < x[1] && b > x[0]; });
  }).map(function (s) { return s.toISOString(); });
}

/* ---------- Booking ---------- */

function book_(d) {
  var name = clean_(d.name, 120), email = clean_(d.email, 200);
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || !d.slot) return { ok: false, error: 'missing_details' };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'busy_try_again' };
  try {
    var start = new Date(d.slot);
    if (isNaN(start) || freeSlots_().indexOf(start.toISOString()) === -1) return { ok: false, error: 'slot_taken' };
    var end = new Date(start.getTime() + CONFIG.SLOT_MINUTES * 60e3);

    var b = {
      name: name, email: email, phone: clean_(d.phone, 40), location: clean_(d.location, 120),
      what_brings_you: clean_(d.what_brings_you, 2000), feel_more: clean_(d.feel_more, 300),
      experience: clean_(d.experience, 100), heard_from: clean_(d.heard_from, 100),
      timezone: clean_(d.timezone, 60), source: clean_(d.source, 200)
    };
    var ev = createEvent_(b, start, end);
    SpreadsheetApp.flush();
    log_('Bookings', [new Date(), fmt_(start, CONFIG.TIMEZONE, 'EEE d MMM yyyy, h:mm a'), b.name, b.email, b.phone, b.location,
      b.what_brings_you, b.feel_more, b.experience, b.heard_from, b.source, b.timezone, ev.meet, 'Booked']);
    emailClient_(b, start, ev);
    emailOwner_(b, start, ev);
    return { ok: true, start: start.toISOString(), meet: ev.meet };
  } finally {
    lock.releaseLock();
  }
}

function createEvent_(b, start, end) {
  var desc = [
    'Free discovery call booked through ' + CONFIG.SITE, '',
    'Name: ' + b.name, 'Email: ' + b.email, 'Phone: ' + b.phone,
    b.location ? 'Based in: ' + b.location : '',
    b.timezone ? 'Their time zone: ' + b.timezone : '', '',
    b.what_brings_you ? 'What brings them: ' + b.what_brings_you : '',
    b.feel_more ? 'Would love to feel: ' + b.feel_more : '',
    b.experience ? 'Creative experience: ' + b.experience : '',
    b.heard_from ? 'Found you through: ' + b.heard_from : '',
    b.source ? 'Came from: ' + b.source : ''
  ].join('\n').replace(/\n{3,}/g, '\n\n').trim();
  var title = CONFIG.EVENT_TITLE + ' · ' + b.name;

  // Preferred: Google Calendar API service (gives every call its own Google Meet link)
  if (typeof Calendar !== 'undefined') {
    var ev = Calendar.Events.insert({
      summary: title,
      description: desc,
      start: { dateTime: start.toISOString(), timeZone: CONFIG.TIMEZONE },
      end: { dateTime: end.toISOString(), timeZone: CONFIG.TIMEZONE },
      attendees: [{ email: b.email, displayName: b.name }],
      conferenceData: { createRequest: { requestId: Utilities.getUuid(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 60 }, { method: 'popup', minutes: 10 }] }
    }, CONFIG.CALENDAR_ID, { conferenceDataVersion: 1, sendUpdates: 'all' });
    return { id: ev.id, meet: ev.hangoutLink || CONFIG.MEET_LINK || '', link: ev.htmlLink || '' };
  }
  // Fallback: plain calendar event (uses MEET_LINK if set)
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID) || CalendarApp.getDefaultCalendar();
  var e2 = cal.createEvent(title, start, end, {
    description: desc + (CONFIG.MEET_LINK ? '\n\nVideo link: ' + CONFIG.MEET_LINK : ''),
    location: CONFIG.MEET_LINK || 'Online', guests: b.email, sendInvites: true
  });
  return { id: e2.getId(), meet: CONFIG.MEET_LINK || '', link: '' };
}

/* ---------- Contact messages ---------- */

function contact_(d) {
  var m = {
    name: clean_(d.name, 120), email: clean_(d.email, 200), phone: clean_(d.phone, 40),
    message: clean_(d.message, 4000), source: clean_(d.source, 200)
  };
  if (!m.name || !m.email || !m.message) return { ok: false, error: 'missing_details' };
  log_('Messages', [new Date(), m.name, m.email, m.phone, m.message, m.source, 'New']);
  MailApp.sendEmail({
    to: owner_(), replyTo: m.email, name: CONFIG.SENDER_NAME,
    subject: 'New message from ' + m.name + ' (discovery call page)',
    htmlBody: wrap_('New message', '<p>Just reply to this email to answer ' + h_(m.name) + '.</p>' +
      table_([['Name', m.name], ['Email', m.email], ['Phone', m.phone], ['Came from', m.source]]) +
      '<p style="margin-top:18px;white-space:pre-line">' + h_(m.message) + '</p>')
  });
  return { ok: true };
}

/* ---------- Emails ---------- */

function emailClient_(b, start, ev) {
  var first = b.name.split(/\s+/)[0];
  var whenUae = fmt_(start, CONFIG.TIMEZONE, "EEEE d MMMM yyyy 'at' h:mm a") + ' (UAE time)';
  var whenLocal = '';
  if (b.timezone && b.timezone !== CONFIG.TIMEZONE) {
    var l = fmt_(start, b.timezone, "EEEE d MMMM 'at' h:mm a");
    if (l && l !== fmt_(start, CONFIG.TIMEZONE, "EEEE d MMMM 'at' h:mm a")) whenLocal = l + ' your time (' + b.timezone.replace(/_/g, ' ') + ')';
  }
  var body =
    '<p>Dear ' + h_(first) + ',</p>' +
    '<p>Thank you for booking your free discovery call. I\'m really looking forward to meeting you.</p>' +
    '<div style="background:#E9C843;border-radius:14px;padding:18px 20px;margin:20px 0;color:#0A5C59">' +
      '<div style="font:600 11px/1 Arial,sans-serif;letter-spacing:.2em;text-transform:uppercase">Your call</div>' +
      '<div style="font:italic 600 20px/1.35 Georgia,serif;margin-top:8px">' + h_(whenUae) + '</div>' +
      (whenLocal ? '<div style="margin-top:4px">' + h_(whenLocal) + '</div>' : '') +
      '<div style="margin-top:4px">20–30 minutes · online video call</div>' +
    '</div>' +
    (ev.meet ? '<p style="text-align:center;margin:24px 0"><a href="' + h_(ev.meet) + '" style="background:#0B7A76;color:#fff;text-decoration:none;padding:14px 26px;border-radius:999px;font-weight:bold;display:inline-block">Join the call (Google Meet)</a><br><span style="font-size:13px;color:#636679">' + h_(ev.meet) + '</span></p>' : '') +
    '<p>You\'ll also receive a calendar invitation, so the call is saved in your calendar with the link.</p>' +
    '<p><b>Before we meet</b>, there is nothing to prepare. Find a quiet corner, and come as you are. If you like, pick up a pencil, a brush or a ball of yarn, make one mark today, and date it.</p>' +
    '<p>Need to change the time? Just reply to this email and we\'ll find another moment.</p>' +
    '<p style="margin-top:22px">With love,<br><span style="font:italic 600 20px Georgia,serif;color:#0B7A76">Mery</span></p>';
  MailApp.sendEmail({
    to: b.email, replyTo: owner_(), name: CONFIG.SENDER_NAME,
    subject: 'Your discovery call with Mery is confirmed · ' + fmt_(start, CONFIG.TIMEZONE, 'EEE d MMM, h:mm a') + ' UAE',
    htmlBody: wrap_('You\'re booked', body)
  });
}

function emailOwner_(b, start, ev) {
  var rows = [
    ['When', fmt_(start, CONFIG.TIMEZONE, "EEEE d MMMM yyyy 'at' h:mm a") + ' (UAE)'],
    ['Name', b.name], ['Email', b.email], ['Phone', b.phone], ['Based in', b.location],
    ['Their time zone', b.timezone], ['What brings them', b.what_brings_you], ['Would love to feel', b.feel_more],
    ['Creative experience', b.experience], ['Found you through', b.heard_from], ['Came from', b.source],
    ['Google Meet', ev.meet]
  ];
  var links = (ev.link ? '<a href="' + h_(ev.link) + '">Open in Google Calendar</a> · ' : '') +
    '<a href="' + h_(sheet_().getUrl()) + '">All bookings (Google Sheet)</a>';
  MailApp.sendEmail({
    to: owner_(), replyTo: b.email, name: CONFIG.SENDER_NAME,
    subject: 'New discovery call: ' + b.name + ' · ' + fmt_(start, CONFIG.TIMEZONE, 'EEE d MMM, h:mm a'),
    htmlBody: wrap_('New discovery call booked', '<p>It\'s in your Google Calendar and ' + h_(b.name.split(/\s+/)[0]) +
      ' has been sent a confirmation. Reply to this email to write to them.</p>' + table_(rows) + '<p style="margin-top:18px">' + links + '</p>')
  });
}

function notifyOwnerOfError_(err, data) {
  try {
    MailApp.sendEmail(owner_(), 'Discovery call page: something went wrong',
      'A visitor tried to ' + (data && data.action) + ' but it failed.\n\nError: ' + err + '\n\nDetails they sent:\n' +
      JSON.stringify(data, null, 2) + '\n\nPlease contact them if they left an email.');
  } catch (e) {}
}

function wrap_(heading, inner) {
  return '<div style="background:#FBF8F4;padding:28px 12px;font:16px/1.6 Arial,Helvetica,sans-serif;color:#2A2D3E">' +
    '<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden;border:1px solid #ece6dc">' +
    '<div style="background:#13B5AE;padding:22px 26px">' +
      '<div style="font:italic 600 22px/1 Georgia,serif;color:#fff">Mery</div>' +
      '<div style="font:600 10px/1 Arial,sans-serif;letter-spacing:.24em;text-transform:uppercase;color:#ffffff;margin-top:6px">Creative Journey</div>' +
    '</div>' +
    '<div style="padding:26px">' +
      '<div style="font:italic 600 26px/1.2 Georgia,serif;color:#0B7A76">' + h_(heading) + '</div>' +
      '<div style="width:56px;height:4px;background:#E9C843;border-radius:2px;margin:14px 0 18px"></div>' + inner +
    '</div>' +
    '<div style="padding:16px 26px;background:#F3ECE0;font-size:12px;color:#636679">Mery Creative Journey · ' +
      '<a href="https://www.instagram.com/merycreativejourney/" style="color:#0B7A76">@MeryCreativeJourney</a> · ' +
      '<a href="https://paintingsuae.com/" style="color:#0B7A76">paintingsuae.com</a><br>' +
      'A creative and spiritual wellness offering, not a substitute for medical or psychological care.</div>' +
    '</div></div>';
}

function table_(rows) {
  return '<table style="width:100%;border-collapse:collapse;font-size:15px">' + rows.filter(function (r) { return r[1]; }).map(function (r) {
    return '<tr><td style="padding:8px 10px 8px 0;border-bottom:1px solid #eee;font-weight:bold;color:#0B7A76;vertical-align:top;width:38%">' + h_(r[0]) +
      '</td><td style="padding:8px 0;border-bottom:1px solid #eee;white-space:pre-line">' + h_(r[1]) + '</td></tr>';
  }).join('') + '</table>';
}

/* ---------- Google Sheet log ---------- */

var HEADERS = {
  Bookings: ['Booked on', 'Call (UAE time)', 'Name', 'Email', 'Phone', 'Based in', 'What brings them', 'Would love to feel',
    'Creative experience', 'Found you through', 'Came from', 'Their time zone', 'Google Meet', 'Status'],
  Messages: ['Received', 'Name', 'Email', 'Phone', 'Message', 'Came from', 'Status']
};

function sheet_() {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty('SHEET_ID'), ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create(CONFIG.SHEET_NAME);
    props.setProperty('SHEET_ID', ss.getId());
    var first = ss.getSheets()[0];
    first.setName('Bookings');
    ss.insertSheet('Messages');
    Object.keys(HEADERS).forEach(function (n) {
      var sh = ss.getSheetByName(n);
      sh.getRange(1, 1, 1, HEADERS[n].length).setValues([HEADERS[n]]).setFontWeight('bold').setBackground('#13B5AE').setFontColor('#ffffff');
      sh.setFrozenRows(1);
    });
  }
  return ss;
}

function log_(tab, row) {
  var sh = sheet_().getSheetByName(tab);
  sh.appendRow(row.map(function (v) { return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v; }));
}

/* ---------- Helpers ---------- */

function owner_() { return CONFIG.OWNER_EMAIL || Session.getEffectiveUser().getEmail(); }
function clean_(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max); }
function h_(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function fmt_(d, tz, pattern) { try { return Utilities.formatDate(d, tz, pattern); } catch (e) { return ''; } }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------- Run once after pasting (gives permission, creates the Sheet, sends you a test email) ---------- */

function setup() {
  var ss = sheet_();
  var slots = freeSlots_();
  var hasMeet = typeof Calendar !== 'undefined';
  MailApp.sendEmail({
    to: owner_(), name: CONFIG.SENDER_NAME, subject: 'Your discovery call booking system is ready',
    htmlBody: wrap_('All set up', '<p>Your booking page can now put calls in your Google Calendar and send confirmation emails.</p>' +
      table_([['Free times found', String(slots.length) + ' in the next ' + CONFIG.DAYS_AHEAD + ' days'],
        ['First free time', slots[0] ? fmt_(new Date(slots[0]), CONFIG.TIMEZONE, "EEEE d MMMM 'at' h:mm a") : 'none'],
        ['Google Meet links', hasMeet ? 'Yes, a new link for every call' : 'Not yet: add the Google Calendar API service']]) +
      '<p style="margin-top:18px"><a href="' + h_(ss.getUrl()) + '">Your bookings sheet</a></p>')
  });
  console.log('Sheet: ' + ss.getUrl());
  console.log('Free times: ' + slots.length + (slots[0] ? ', first ' + slots[0] : ''));
  console.log('Google Meet links: ' + (hasMeet ? 'on' : 'off (add the Google Calendar API service)'));
}
