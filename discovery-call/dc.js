/* Mery Creative Journey — discovery call pages
   Bookings and messages go to Mery's own Google account through a small Google Apps Script
   (tools/discovery-call-booking.gs): the call goes into her Google Calendar with a Meet link,
   the client and Mery each get a confirmation email, and every booking is logged in a Google Sheet. */
(function () {
  // ===== Settings =====
  // Paste the Apps Script web app URL here (Deploy → Manage deployments → Web app URL).
  var API_URL = '';
  // Mery's available times, UAE time (used to draw the calendar; the script checks them again
  // against her Google Calendar so nobody can book a time that's already taken).
  // 0 = Sunday … 6 = Saturday. Each range is start–end; the last call starts 30 minutes before the end.
  var AVAILABILITY = { 2: [['19:00', '21:00']], 4: [['19:00', '21:00']], 6: [['11:00', '12:30']] };
  var SLOT_MIN = 30, MIN_NOTICE_HOURS = 12, DAYS_AHEAD = 60, UAE_OFFSET = 4; // the UAE has no daylight saving
  var MAIL = 'merycreativejourney@gmail.com';
  // ====================

  function track(name, params) { try { if (window.gtag) window.gtag('event', name, params || {}); } catch (e) {} }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // ---- Where the visitor came from ----
  function getSource() {
    var key = 'mcj_source', saved = null;
    try { saved = sessionStorage.getItem(key); } catch (e) {}
    if (saved) return saved;
    var q = new URLSearchParams(location.search), parts = [];
    ['utm_source', 'utm_medium', 'utm_campaign'].forEach(function (k) { if (q.get(k)) parts.push(q.get(k)); });
    var src = parts.join(' / ');
    if (!src && document.referrer) {
      try { var h = new URL(document.referrer).hostname; if (h !== location.hostname) src = 'referrer: ' + h; } catch (e) {}
    }
    src = src || 'direct';
    try { sessionStorage.setItem(key, src); } catch (e) {}
    return src;
  }
  var source = getSource();
  var visitorTz = '';
  try { visitorTz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}

  document.querySelectorAll('[data-cta]').forEach(function (a) {
    a.addEventListener('click', function () { track('dc_book_click', { location: a.getAttribute('data-cta'), source: source }); });
  });

  function post(data) {
    // A plain-text body keeps this a "simple" request, which Google Apps Script accepts from any website
    return fetch(API_URL, { method: 'POST', body: JSON.stringify(data) })
      .then(function (r) { return r.json(); })
      .then(function (j) { if (!j || !j.ok) { var e = new Error((j && j.error) || 'failed'); e.code = j && j.error; throw e; } return j; });
  }
  function mailtoFor(subject, body) {
    return 'mailto:' + MAIL + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  }
  function emailOk(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v).trim()); }

  // ---- Contact form (landing page) ----
  var cf = document.getElementById('contact-form');
  if (cf) {
    cf.addEventListener('submit', function (e) {
      e.preventDefault();
      var err = document.getElementById('c-err'), ok = document.getElementById('c-ok');
      var f = cf.elements;
      if (!f.name.value.trim() || !emailOk(f.email.value) || !f.message.value.trim() || !f.consent.checked) { err.classList.add('show'); return; }
      err.classList.remove('show');
      if (f.company.value) return;
      var data = {
        action: 'contact', name: f.name.value.trim(), email: f.email.value.trim(),
        phone: f.phone.value.trim() ? (f.country_code ? f.country_code.value + ' ' : '') + f.phone.value.trim() : '',
        message: f.message.value.trim(), source: source, page: location.pathname
      };
      var btn = cf.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Sending…';
      var p = API_URL ? post(data) : Promise.reject(new Error('no api'));
      p.then(function () {
        track('dc_contact_submitted', { source: source });
        cf.style.display = 'none'; ok.classList.add('show');
      }).catch(function () {
        btn.disabled = false; btn.textContent = 'Send message';
        var body = 'Name: ' + data.name + '\nEmail: ' + data.email + '\nPhone: ' + data.phone + '\n\n' + data.message;
        ok.innerHTML = '<h3>Almost there</h3><p style="margin-top:8px">Your message couldn\'t be sent from the page. Tap below to send it by email instead, or write to ' + MAIL + '.</p>' +
          '<p style="margin-top:14px"><a class="btn small" href="' + mailtoFor('Discovery call question', body) + '">Send by email</a></p>';
        ok.classList.add('show');
      });
    });
  }

  // ---- Booking page ----
  var bf = document.getElementById('book-form');
  if (!bf) return;

  var isLiveSite = /(^|\.)paintingsuae\.com$/.test(location.hostname);
  if (!API_URL && !isLiveSite) {
    var bar = document.createElement('div');
    bar.className = 'preview-note';
    bar.textContent = 'Preview: bookings are not sent yet. The calendar shows Mery\'s set times.';
    document.body.insertBefore(bar, document.body.firstChild);
  }

  // Dates: "UAE wall-clock" = UTC fields shifted by +4h
  function uaeParts(d) { var u = new Date(d.getTime() + UAE_OFFSET * 3600e3); return { y: u.getUTCFullYear(), m: u.getUTCMonth(), d: u.getUTCDate() }; }
  function uaeToDate(y, m, d, h, mi) { return new Date(Date.UTC(y, m, d, h - UAE_OFFSET, mi)); }
  function dayKey(y, m, d) { return y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0'); }

  function localSlots() {
    var out = [], now = new Date(), earliest = now.getTime() + MIN_NOTICE_HOURS * 3600e3, t = uaeParts(now);
    for (var i = 0; i <= DAYS_AHEAD; i++) {
      var day = new Date(Date.UTC(t.y, t.m, t.d + i)), ranges = AVAILABILITY[day.getUTCDay()] || [];
      ranges.forEach(function (r) {
        var a = r[0].split(':').map(Number), b = r[1].split(':').map(Number);
        for (var mins = a[0] * 60 + a[1]; mins + SLOT_MIN <= b[0] * 60 + b[1]; mins += SLOT_MIN) {
          var s = uaeToDate(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), Math.floor(mins / 60), mins % 60);
          if (s.getTime() >= earliest) out.push(s.toISOString());
        }
      });
    }
    return out;
  }

  function fmt(d, opts, tz) {
    try { return new Intl.DateTimeFormat('en-GB', Object.assign({ timeZone: tz }, opts)).format(d); }
    catch (e) { return d.toUTCString(); }
  }
  var showLocal = false;
  try {
    var probe = new Date();
    showLocal = !!visitorTz && fmt(probe, { hour: 'numeric', minute: 'numeric', hour12: false }, visitorTz) !== fmt(probe, { hour: 'numeric', minute: 'numeric', hour12: false }, 'Asia/Dubai');
  } catch (e) {}
  if (showLocal) document.getElementById('tz-note').textContent = ', with your own time (' + visitorTz.replace(/_/g, ' ') + ') shown underneath';
  function timeUae(d) { return fmt(d, { hour: 'numeric', minute: '2-digit', hour12: true }, 'Asia/Dubai'); }
  function timeLocal(d) { return fmt(d, { weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true }, visitorTz); }
  function longDate(d) { return fmt(d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, 'Asia/Dubai'); }

  var byDay = {}, viewY, viewM, minMonth, maxMonth, selDay = null, selSlot = null;
  var grid = document.getElementById('cal-grid'), status = document.getElementById('cal-status');

  function setSlots(list) {
    byDay = {};
    list.forEach(function (iso) {
      var d = new Date(iso), p = uaeParts(d), k = dayKey(p.y, p.m, p.d);
      (byDay[k] = byDay[k] || []).push(d);
    });
    var keys = Object.keys(byDay).sort(), t = uaeParts(new Date()), last = keys[keys.length - 1], first = keys[0];
    minMonth = t.y * 12 + t.m;
    maxMonth = last ? (+last.slice(0, 4)) * 12 + (+last.slice(5, 7) - 1) : minMonth;
    viewY = first ? +first.slice(0, 4) : t.y; viewM = first ? +first.slice(5, 7) - 1 : t.m;
    status.textContent = keys.length ? 'Highlighted days have free times.' : 'No free times right now. Please write to me at ' + MAIL + '.';
    draw();
  }

  function draw() {
    document.getElementById('month-label').textContent = fmt(new Date(Date.UTC(viewY, viewM, 15)), { month: 'long', year: 'numeric' }, 'UTC');
    document.getElementById('prev').disabled = viewY * 12 + viewM <= minMonth;
    document.getElementById('next').disabled = viewY * 12 + viewM >= maxMonth;
    var html = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(function (d) { return '<span class="dow">' + d + '</span>'; }).join('');
    var firstW = (new Date(Date.UTC(viewY, viewM, 1)).getUTCDay() + 6) % 7, days = new Date(Date.UTC(viewY, viewM + 1, 0)).getUTCDate();
    for (var i = 0; i < firstW; i++) html += '<span></span>';
    for (var d = 1; d <= days; d++) {
      var k = dayKey(viewY, viewM, d);
      if (byDay[k]) {
        var name = fmt(new Date(Date.UTC(viewY, viewM, d, 12)), { weekday: 'long', day: 'numeric', month: 'long' }, 'UTC');
        html += '<button type="button" data-day="' + k + '" aria-pressed="' + (k === selDay) + '" aria-label="' + esc(name) + ', ' + byDay[k].length + ' times free">' + d + '</button>';
      } else html += '<span class="d" aria-hidden="true">' + d + '</span>';
    }
    grid.innerHTML = html;
  }

  function showTimes(k) {
    selDay = k; draw();
    var list = byDay[k] || [];
    document.getElementById('times-label').textContent = longDate(list[0]);
    document.getElementById('time-list').innerHTML = list.map(function (d) {
      var iso = d.toISOString();
      return '<button type="button" data-slot="' + iso + '" aria-pressed="' + (iso === selSlot) + '">' + esc(timeUae(d)) +
        (showLocal ? '<small>' + esc(timeLocal(d)) + ' your time</small>' : '') + '</button>';
    }).join('');
    document.getElementById('times').hidden = false;
  }

  function chooseSlot(iso) {
    selSlot = iso; bf.elements.slot.value = iso;
    document.querySelectorAll('#time-list button').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-slot') === iso); });
    var d = new Date(iso);
    document.getElementById('chosen').hidden = false;
    document.getElementById('chosen-date').textContent = longDate(d);
    document.getElementById('chosen-time').textContent = timeUae(d) + ' UAE time' + (showLocal ? ' · ' + timeLocal(d) + ' your time' : '');
    document.getElementById('e1').classList.remove('show');
    track('dc_time_selected', { source: source });
  }

  grid.addEventListener('click', function (e) { var b = e.target.closest('button[data-day]'); if (b) showTimes(b.getAttribute('data-day')); });
  document.getElementById('time-list').addEventListener('click', function (e) { var b = e.target.closest('button[data-slot]'); if (b) chooseSlot(b.getAttribute('data-slot')); });
  document.getElementById('prev').addEventListener('click', function () { viewM--; if (viewM < 0) { viewM = 11; viewY--; } draw(); });
  document.getElementById('next').addEventListener('click', function () { viewM++; if (viewM > 11) { viewM = 0; viewY++; } draw(); });

  function loadSlots() {
    status.textContent = 'Loading available times…';
    if (!API_URL) { setSlots(localSlots()); return; }
    fetch(API_URL + '?action=slots')
      .then(function (r) { return r.json(); })
      .then(function (j) { if (!j || !j.slots) throw new Error('bad'); setSlots(j.slots); })
      .catch(function () { setSlots(localSlots()); });
  }
  loadSlots();

  // ---- Steps ----
  var current = 1;
  function go(n) {
    current = n;
    for (var i = 1; i <= 5; i++) document.getElementById('s' + i).classList.toggle('on', i === n);
    document.querySelectorAll('.progress li').forEach(function (li) {
      var p = +li.getAttribute('data-p'); li.classList.toggle('on', p === n); li.classList.toggle('done', p < n || n === 5);
    });
    var panel = document.querySelector('.panel');
    if (panel.getBoundingClientRect().top < 0) panel.scrollIntoView({ behavior: 'smooth' });
    track('dc_step', { step: n, source: source });
  }
  function checkStep(n) {
    var f = bf.elements;
    if (n === 1 && !selSlot) { document.getElementById('e1').classList.add('show'); return false; }
    if (n === 2) {
      var ok = f.name.value.trim() && emailOk(f.email.value) && f.phone.value.replace(/\D/g, '').length >= 6;
      document.getElementById('e2').classList.toggle('show', !ok);
      return !!ok;
    }
    return true;
  }
  function collect() {
    var f = bf.elements, feel = [];
    bf.querySelectorAll('input[name=feel_more]:checked').forEach(function (c) { feel.push(c.value); });
    var exp = bf.querySelector('input[name=experience]:checked');
    var cc = f.country_code.options[f.country_code.selectedIndex];
    return {
      action: 'book', slot: selSlot, name: f.name.value.trim(), email: f.email.value.trim(),
      phone: f.country_code.value + ' ' + f.phone.value.trim().replace(/^0+/, ''), phone_country: cc ? cc.getAttribute('data-r') : '',
      location: f.location.value.trim(), what_brings_you: f.what_brings_you.value.trim(),
      feel_more: feel.join(', '), experience: exp ? exp.value : '', heard_from: f.heard_from.value,
      timezone: visitorTz, source: source, company: f.company.value
    };
  }
  function review() {
    var d = collect(), when = new Date(d.slot);
    var rows = [
      ['Date', longDate(when)], ['Time', timeUae(when) + ' UAE time' + (showLocal ? ' (' + timeLocal(when) + ' your time)' : '')],
      ['Name', d.name], ['Email', d.email], ['Phone', d.phone], ['Based in', d.location],
      ['What brings you', d.what_brings_you], ['Would love to feel', d.feel_more], ['Creative experience', d.experience], ['Found me through', d.heard_from]
    ];
    document.getElementById('review').innerHTML = rows.filter(function (r) { return r[1]; })
      .map(function (r) { return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>'; }).join('');
  }
  bf.addEventListener('click', function (e) {
    var nx = e.target.closest('[data-next]'), pv = e.target.closest('[data-prev]');
    if (nx) { var to = +nx.getAttribute('data-next'); if (!checkStep(to - 1)) return; if (to === 4) review(); go(to); }
    if (pv) go(+pv.getAttribute('data-prev'));
  });

  bf.addEventListener('submit', function (e) {
    e.preventDefault();
    if (current !== 4) return;
    var consent = document.getElementById('b-consent'), sendErr = document.getElementById('e-send');
    document.getElementById('e4').classList.toggle('show', !consent.checked);
    if (!consent.checked) return;
    sendErr.classList.remove('show');
    var data = collect(), btn = document.getElementById('confirm');
    btn.disabled = true; btn.textContent = 'Booking your call…';
    var done = function () {
      track('dc_booking_completed', { source: source, heard_from: data.heard_from });
      var when = new Date(data.slot);
      document.getElementById('who').textContent = data.name.split(/\s+/)[0];
      document.getElementById('done-when').textContent = longDate(when) + ' at ' + timeUae(when) + ' UAE time';
      document.getElementById('done-email').textContent = data.email;
      go(5);
    };
    if (!API_URL && !isLiveSite) { setTimeout(function () { btn.disabled = false; btn.textContent = 'Confirm my call'; done(); }, 600); return; }
    if (!API_URL) {
      // Booking system not connected yet: send the request to Mery by email instead
      var when = new Date(data.slot);
      var body = 'Hi Mery, I would like to book my free discovery call.\n\nTime: ' + longDate(when) + ' at ' + timeUae(when) + ' UAE time\n' +
        'Name: ' + data.name + '\nEmail: ' + data.email + '\nPhone: ' + data.phone + (data.location ? '\nBased in: ' + data.location : '') +
        (data.what_brings_you ? '\n\nWhat brings me: ' + data.what_brings_you : '') + (data.feel_more ? '\nI would love to feel: ' + data.feel_more : '') +
        (data.experience ? '\nCreative experience: ' + data.experience : '') + (data.heard_from ? '\nFound you through: ' + data.heard_from : '');
      btn.disabled = false; btn.textContent = 'Confirm my call';
      track('dc_booking_emailed', { source: source });
      location.href = mailtoFor('Discovery call booking: ' + data.name, body);
      document.getElementById('who').textContent = data.name.split(/\s+/)[0];
      document.querySelector('#s5 > p').innerHTML = 'Your requested time: <b>' + esc(longDate(when) + ' at ' + timeUae(when)) + ' UAE time</b>.';
      document.querySelector('#s5 .callout').innerHTML = 'Your email app has opened with your booking request. Please press <b>send</b>, and Mery will confirm your call by email. If nothing opened, write to ' + MAIL + '.';
      go(5);
      return;
    }
    post(data).then(done).catch(function (err) {
      btn.disabled = false; btn.textContent = 'Confirm my call';
      if (err.code === 'slot_taken') {
        sendErr.textContent = 'Sorry, that time was just taken. Please choose another time.';
        sendErr.classList.add('show');
        selSlot = null; selDay = null; bf.elements.slot.value = '';
        document.getElementById('chosen').hidden = true; document.getElementById('times').hidden = true;
        loadSlots();
        setTimeout(function () { sendErr.classList.remove('show'); go(1); }, 2200);
      } else {
        sendErr.innerHTML = 'Sorry, something went wrong and your call wasn\'t booked. Please try again, or email me at <a href="mailto:' + MAIL + '">' + MAIL + '</a>.';
        sendErr.classList.add('show');
      }
      track('dc_booking_failed', { reason: err.code || 'network' });
    });
  });
})();
