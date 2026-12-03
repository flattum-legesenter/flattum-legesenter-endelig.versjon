#!/usr/bin/env python3
"""Connects the existing public page (index.html) to the admin system.

Usage:  python3 tools/apply-public-integration.py index.html   (already applied in this repository)

Exact text replacements only. If any expected piece of the page has changed,
the script stops and writes nothing, so it can never half-apply.
Safe to run twice: it refuses if the page is already patched.

What it changes in the page script:
  1. getHolidayName(): moveable holidays (Easter-based) are calculated for every
     year. The page only listed 2025 and 2026, so from 2027 Good Friday, Easter,
     Ascension and Whitsun would otherwise show as normal open days.
  2. flattumCalendarEntry()/flattumEntryTitle()/flattumEsc(): look up calendar
     changes loaded by assets/js/site-content.js.
  3. buildWeeklyHoursTable(): closed days, changed hours and extra opening days
     from the admin calendar. Titles are HTML-escaped (this table uses innerHTML).
  4. updateInfoCards(): today's open/closed status follows the calendar.
  5. Loads assets/js/site-content.js and adds two small CSS rules.
"""
import sys

MARK = 'flattumCalendarEntry'

PATCHES = [
    # 1 + 2: helpers next to getHolidayName
    ("""  key = dd + '.' + mm;
  if (H[key]) return H[key][currentLang] || H[key]['nb'];
  return null;
}
""", """  key = dd + '.' + mm;
  if (H[key]) return H[key][currentLang] || H[key]['nb'];
  // Moveable holidays for years not listed above, using the same names.
  var moveable = flattumMoveableHolidayKey(dateObj);
  if (moveable && H[moveable]) return H[moveable][currentLang] || H[moveable]['nb'];
  return null;
}

/* Easter-based holidays → the key of the same holiday in the 2026 list above. */
function flattumMoveableHolidayKey(dateObj) {
  var y = dateObj.getFullYear();
  var a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  var f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  var i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  var easter = Date.UTC(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
  var offset = Math.round((Date.UTC(y, dateObj.getMonth(), dateObj.getDate()) - easter) / 86400000);
  return { '-2': '03.04.2026', '0': '05.04.2026', '1': '06.04.2026', '39': '14.05.2026', '49': '24.05.2026', '50': '25.05.2026' }[offset] || null;
}

/* Calendar changes from the admin panel (loaded by assets/js/site-content.js). */
function flattumCalendarEntry(dateObj) {
  var list = window.__flattumCalendarEntries;
  if (!list) return null;
  var iso = dateObj.getFullYear() + '-' + String(dateObj.getMonth() + 1).padStart(2, '0') + '-' + String(dateObj.getDate()).padStart(2, '0');
  for (var i = 0; i < list.length; i++) {
    if (list[i].start_date <= iso && iso <= list[i].end_date) return list[i];
  }
  return null;
}
function flattumEntryTitle(entry) {
  var c = entry.content && (entry.content[currentLang] || entry.content[entry.source_lang] || entry.content['nb']);
  return c ? c.title : '';
}
function flattumEsc(s) {
  return String(s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; });
}
function flattumHours(hhmm) { var p = String(hhmm).split(':'); return Number(p[0]) + Number(p[1]) / 60; }
"""),

    # 3: weekly table
    ("""    var timeCell;
    if (isClosed) {
      var closedText = tr('hours_closed');""", """    var timeCell;
    var calEntry = flattumCalendarEntry(d);
    if (calEntry) {
      var calTitle = flattumEntryTitle(calEntry);
      isClosed = calEntry.status === 'closed';
      if (calEntry.status === 'closed') {
        timeCell = '<span style="color:#b5bec9;">' + tr('hours_closed') + (calTitle ? ' – ' + flattumEsc(calTitle) : '') + '</span>';
      } else if (calEntry.status === 'modified') {
        timeCell = flattumEsc(calEntry.open_time) + ' – ' + flattumEsc(calEntry.close_time)
                 + (calTitle ? '<span class="hours-entry-note">' + flattumEsc(calTitle) + '</span>' : '');
      } else {
        timeCell = '08:30 – 15:00' + (calTitle ? '<span class="hours-entry-note">' + flattumEsc(calTitle) + '</span>' : '');
      }
    } else if (isClosed) {
      var closedText = tr('hours_closed');"""),

    # 4: today's status
    ("""  var phoneHoursText = isWeekday ? ((day === 5) ? tr('qi_phone_hours_fri') : tr('qi_phone_hours_mth')) : tr('hours_closed');
""", """  var phoneHoursText = isWeekday ? ((day === 5) ? tr('qi_phone_hours_fri') : tr('qi_phone_hours_mth')) : tr('hours_closed');
  var officeHoursText = '08:30–15:00';
  var todayEntry = flattumCalendarEntry(now);
  if (todayEntry) {
    if (todayEntry.status === 'closed') {
      fullyClosed = true; isOpenNow = false; closingSoon = false; phoneHoursText = tr('hours_closed');
    } else {
      var openAt = todayEntry.status === 'modified' ? flattumHours(todayEntry.open_time) : 8.5;
      var closeAt = todayEntry.status === 'modified' ? flattumHours(todayEntry.close_time) : 15;
      fullyClosed = false;
      isOpenNow = hh >= openAt && hh < closeAt - 1;
      closingSoon = hh >= closeAt - 1 && hh < closeAt;
      if (todayEntry.status === 'modified') officeHoursText = todayEntry.open_time + '–' + todayEntry.close_time;
    }
  }
"""),
    ("    todayHoursEl.textContent = fullyClosed ? '' : '08:30–15:00';", "    todayHoursEl.textContent = fullyClosed ? '' : officeHoursText;"),
    ("      if (officeHoursEl) officeHoursEl.textContent = '08:30–15:00';\n    } else if (closingSoon) {",
     "      if (officeHoursEl) officeHoursEl.textContent = officeHoursText;\n    } else if (closingSoon) {"),
    ("      if (officeHoursEl) officeHoursEl.textContent = '08:30–15:00';\n    } else {",
     "      if (officeHoursEl) officeHoursEl.textContent = officeHoursText;\n    } else {"),
    ("      if (officeHoursEl) officeHoursEl.textContent = '08:30–15:00';\n    }\n    if (phoneHoursEl)",
     "      if (officeHoursEl) officeHoursEl.textContent = officeHoursText;\n    }\n    if (phoneHoursEl)"),

    # 5: styles and script
    ("  </style>\n</head>", """    /* Admin calendar and announcements */
    .hours-entry-note { display: block; font-size: .76rem; font-weight: 500; color: var(--c-text-sub); }
    .info-entry--important { border-left: 3px solid var(--c-blue-mid); }
    [dir="rtl"] .info-entry--important { border-left: 1px solid var(--c-border); border-right: 3px solid var(--c-blue-mid); }
    .info-entry__body img { max-width: 100%; height: auto; border-radius: var(--r-sm); margin: 10px 0; }
    .info-entry__body ul, .info-entry__body ol { padding-left: 1.3em; margin: 8px 0; }
    .info-entry__body ul { list-style: disc; }
    .info-entry__body h4 { font-size: 1rem; color: var(--c-text); margin: 12px 0 4px; }
  </style>
</head>"""),
    ("</script>\n\n</body>", "</script>\n<script type=\"module\" src=\"/assets/js/site-content.js\"></script>\n\n</body>"),
]


def main(path):
    with open(path, encoding='utf-8') as f:
        html = f.read()
    if MARK in html:
        sys.exit('Already patched – nothing to do.')
    for i, (old, new) in enumerate(PATCHES, 1):
        count = html.count(old)
        if count != 1:
            sys.exit(f'Patch {i} cannot be applied: expected text found {count} times. The page has changed; nothing was written.')
        html = html.replace(old, new)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(html)
    print(f'Patched {path} ({len(PATCHES)} changes).')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
