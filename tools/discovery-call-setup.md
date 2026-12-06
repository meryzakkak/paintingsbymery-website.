# Discovery call bookings: one-time setup

The booking page at /discovery-call/book/ shows Mery's free times. A small Google Apps Script
(`tools/discovery-call-booking.gs`) running in merycreativejourney@gmail.com then:

- adds each booking to her Google Calendar with a Google Meet link, and invites the client
- emails the client a branded confirmation and emails Mery the booking with all the answers
- logs bookings and contact messages in the Google Sheet "Discovery call bookings"

## Steps (about 5 minutes, on a computer)

1. Open https://script.google.com signed in as merycreativejourney@gmail.com → **New project**. Rename it "Discovery call bookings".
2. Delete the sample code and paste in everything from `discovery-call-booking.gs`. Save.
3. On the left, next to **Services**, click **+** → **Google Calendar API** → **Add** (this gives every call its own Meet link).
4. At the top, choose the function **setup** → **Run** → **Review permissions** → choose the account.
   Google shows "Google hasn't verified this app" because the script is your own: click **Advanced** → **Go to Discovery call bookings** → **Allow**.
   You'll get an email "Your discovery call booking system is ready".
5. **Deploy** → **New deployment** → gear icon → **Web app**. Execute as: **Me**. Who has access: **Anyone**. **Deploy**, then copy the **Web app URL**.
6. Paste that URL into `API_URL` at the top of `discovery-call/dc.js`.

## Day to day

- **Block a time:** put any event in your Google Calendar at that time; it disappears from the booking page.
  (All-day events don't block, so a timed event is needed.)
- **Change your regular hours:** edit `AVAILABILITY` in both the script and `discovery-call/dc.js`,
  then in Apps Script choose Deploy → Manage deployments → edit → Version: New version → Deploy.
- **See every booking:** the "Discovery call bookings" Google Sheet (Bookings and Messages tabs).
