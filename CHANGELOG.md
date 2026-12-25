# Changelog

## BUH-02.53.00 — 2026-12-25 15:24 UTC · [#95](https://github.com/cxsmtp/buh/pull/95)

- **The courier is asked to collect today.** Reported by the owner: booking a courier offered tomorrow as the pickup day, so parcels left a day late. The booking dialog now offers today (UAE date) every time, and the server books today whenever no later day is chosen, for Jeebly and for Eco Express.
- **No stale day from the order.** The day saved when the customer ordered ("tomorrow", often already past) is no longer used: the order shows "Pickup: the day you book" until it is booked, then the day the courier was actually given, which is also the day on the label.
- **A later day is still yours to choose.** Pick another day in the dialog and it is kept; a past day becomes today. On a Sunday Jeebly is asked for Monday, as before, because it collects nothing on Sundays.
- **Day, not time.** Jeebly's booking takes a pickup day and has no field for a time of day, so the shop cannot ask for "in 20 minutes": booking early in the day is what gets a same-day collection.
- **The A5 label prints on one page on iPhone.** Reported by the owner: from an iPhone every label came out as two pages (the second one blank). The printed label filled 209 of A5's 210 mm, and iPhone adds its own print margins; it is now 124 × 186 mm, ending 20 mm before the page does, in a box nothing can spill out of. It is a little smaller on Android and computers too; both barcodes keep their full width on the label.
- **Status.**
  - **Benchmark:** no failed requests in any of 5 rounds (main and this branch alternating, nothing else running). p95 per round, branch vs main: home page 86–113 ms vs 91–108, courier 57–89 ms vs 53–76, catalogue 109–151 ms vs 96–143, gift page 59–71 ms vs 59–190. Requests per second: 845–1,305 vs 904–1,366, 727–1,044 vs 786–1,059, 769–1,028 vs 826–1,141, 838–1,019 vs 753–1,165. Both builds got faster together from round to round, and the few milliseconds between them are within that spread; none of the four pages runs the changed code (booking a courier, and the print styles).
  - **Tests:** 1,528 of 1,528 (171 files) here, every file on its first run. New: a booking collects today (fails on the last release: it booked the 26th on the 25th); the booking dialog's day and the printed label's size in a browser at 375 and 1280 px. iPhone's own print engine cannot be run here (Chrome's only), so the label is checked by its printed size and still needs one print from an iPhone.
  - **Dependency audit:** `npm audit`: 0 vulnerabilities (development tools included).
  - **Security scan:** Checkmarx One through its API: 32 findings were open in code, all false positives, each read and marked not exploitable with its reason: 28 that main's scan raised after the last release (23 in test files with made-up passwords, 4 in the restore script, which prints a password's date or fingerprint and never the password, 1 the blank defaults of the payment form) and 4 new ones in a test file changed here. Two made-up passwords written out in one test, which a second Checkmarx project reported on every pull request, are now made when the test runs. Left: 105 base-image findings and 4 repository-settings findings.

## BUH-02.52.00 — 2026-12-23 22:44 UTC · [#94](https://github.com/cxsmtp/buh/pull/94)

- **Parcels are followed by the shop itself.** Asked by the owner: once Jeebly has given a tracking number, nobody should mark the order by hand. The shop asks Jeebly about every parcel on the move at each 15-minute check and moves the order itself: dispatched when Jeebly has picked it up, out for delivery, delivered.
- **Only on Jeebly's own words.** An order moves forwards only, only for a real booking, only on the answer for its own tracking number, and each move is in the audit log and the order's history. If Jeebly says something went wrong (not delivered, returned, cancelled, lost), the order is not changed: it is flagged for you, once.
- **The invoice makes itself.** When an order is delivered (by Jeebly or handed over), the shop makes its invoice and emails it to the customer, once, if they gave an email. The invoice line on the order opens it, sends it again or sends it on WhatsApp.
- **Fewer buttons on an order.** The second "Receipt / invoice" button is gone (one invoice, one place). With a courier booked, "Mark dispatched", "Mark delivered" and "Handed over in person" fold under "More"; without a courier they stay as they were. "Refresh tracking" stays, and now also brings the order up to date.
- **Orders by month.** Orders → By month: one month at a time with its sales, delivered, not delivered yet and cancelled, and every order in one list (number, day, customer, items, total, how it was paid, status, delivered on). An order number opens that order; "Download for Excel" gives the list as a file.
- **Newer base for the shop's image.** Node 26.15.1 (was 26.15.0), which carries the runtime's latest security fix; the reverse proxy (Caddy 2.11.9) and the updater's base (Alpine 3.25.1) are already the newest published.
- **Other couriers.** A tracking number typed in for another courier cannot be followed (the shop cannot ask that courier), so those orders keep their buttons.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds, nothing else running). p95, branch vs main: home page 95–106 ms vs 87–137, courier 55–69 ms vs 62–73, catalogue 115–139 ms vs 118–126, gift page 63–82 ms vs 59–87. Requests per second: 864–1,351 vs 910–1,268, 804–994 vs 788–913, 850–980 vs 872–960, 898–966 vs 767–1,018. The ranges overlap in every scenario; none of these pages runs the new code.
  - **Tests:** 1,531 of 1,531 (172 files) here; the backup-password browser file passed on its automatic second try (it fails now and then when three files run at once, as it did once in CI for the last release) and passes on its own. New: following a parcel (5), the same in a browser at 375 and 1280 px (2), the month and the invoice on delivery (2), By month in a browser (2). Two older tests that said "the owner marks delivered" now expect the shop to do it.
  - **Dependency audit:** `npm audit`: 0 vulnerabilities (development tools included).
  - **Security scan:** Checkmarx One through its API: main after the last release has no open finding in the shop's code or its dependencies; this branch had 4 new low ones, all in test files (a made-up phone number in a test order), marked not exploitable with that reason. Left: 106 base-image findings and 4 repository-settings findings. Of the 106, 44 are in the Node base image, most of them in npm's own bundled modules, which the shop's image deletes; the rest are in Caddy's and Alpine's newest published images and wait for their next releases.

## BUH-02.51.00 — 2026-12-23 21:45 UTC · [#93](https://github.com/cxsmtp/buh/pull/93)

- **Past orders from a sheet.** Asked by the owner: bring in every sale made before the shop went live, so all orders and customers are in one place. Money → Past orders: download the sheet, fill in one row per item sold, upload it (Excel or CSV), and import.
- **The sheet.** An Excel workbook with the 20 columns, drop-downs for the emirate, how it was paid, where it was sold and the status, and a second page that explains each column. Needed for every order: the date, the customer's name and phone, the emirate, the item, its price and how it was paid; the rest is optional.
- **Nothing is saved until you press Import.** The shop first shows what it read: how many orders are ready and their total, which rows must be corrected and why (a missing phone, a date it cannot read, rows of one order that disagree), what is missing but optional, and what it tidied (phones written +971…, names given capitals, emirates spelled out). Rows can be corrected on the page, or in the sheet and uploaded again.
- **Never twice.** An order already imported is recognised when the sheet is uploaded again, so the corrected sheet adds only what is new. Each import can be undone in one press (orders changed since are kept).
- **What an imported order is.** An order like any other, on the day it was sold: in Orders, Customers and Reports (so it counts towards the 12-month VAT threshold figure too). Stock is not changed, nothing is sent to the customer, no courier is booked and no invoice number is used.
- **Email replies read more safely.** A reply to a chat that arrives as HTML only is now read by the shop itself in one pass, not by the mail library's HTML parser, which a new advisory says deeply nested markup can stall; that parser is also moved to its fixed version.
- **No spreadsheet library.** Excel files are read and written by the shop's own small reader (size-capped, formulas never run), so there is no new package to keep patched.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds, nothing else running; the machine was slower than on earlier days for both). p95, branch vs main: home page 67–87 ms vs 71–98, courier 58–81 ms vs 50–73, catalogue 88–142 ms vs 103–123, gift page 47–162 ms vs 44–148. Requests per second: 983–1,663 vs 995–1,755, 786–1,110 vs 796–1,089, 890–1,178 vs 920–1,106, 811–1,197 vs 831–1,203. The ranges overlap in every scenario; none of these pages runs the new code.
  - **Tests:** every test in 168 files passed in CI (1,518 in the last run). In each of this release's three CI runs one browser file needed its automatic second try: the app-shell file twice (it did not start within its 15-minute limit, the same unexplained hang as in the last release, also seen on main's code) and the backup-password file once (3 of its 7 tests); each passed on the second try and passes here. New: the import (7), the import in a browser at 375 and 1280 px (2), HTML email replies (3).
  - **Dependency audit:** `npm audit`: 0 vulnerabilities (development tools included), after moving `domutils` to 4.1.2 (six advisories published since the last release) and `nodemailer` to 10.6.11 (CVE-2026-156110, found by the scan; the shop does not use the option it concerns).
  - **Security scan:** Checkmarx One through its API, all engines, on this branch: 424 findings. Code: 56 new, all low, all the same false alarm (the import's validation messages carry only the row number and a fixed sentence, never a phone, email or key), marked not exploitable with that reason; 0 open. Packages: 1 new high (`nodemailer`), fixed here. Infrastructure and secrets: 0 open. Left: 106 base-image findings (15 more than last week, from advisories published since; not yet checked against newer base images, which is the next release's job) and 4 repository-settings findings that only the owner can change.

## BUH-02.50.00 — 2026-12-17 16:30 UTC · [#92](https://github.com/cxsmtp/buh/pull/92)

- **A full security scan, and its findings worked through.** Asked by the owner: scan with Checkmarx One and bring the findings to zero. The first scan of the shop on the owner's Checkmarx One reported 412 findings. This release fixes the real ones; the false alarms are marked in Checkmarx, each with its reason written on it.
- **Fewer and newer packages.** Phone sign-in with Firebase now loads only the two parts of Firebase it uses, which removes 66 packages the shop never ran (among them the ones behind both critical findings); four build tools moved to their fixed versions. Nothing changes for customers.
- **Newer base images.** The shop runs on Node 26.15.0 on Alpine 3.25, the updater on Alpine 3.25.1 with the 29.10.2 container tool, and the proxy and updater images now take every Alpine security fix when they are built, not only one.
- **Small hardening.** The "too many requests" reply and the private-link redirect, which the shop writes itself, now carry the same transport and framing headers as every other page; the accounts export and the bill upload use unguessable names.
- **A security policy.** SECURITY.md says how to report a vulnerability privately and what to expect.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds, nothing else running). p95, branch vs main: home page 64–71 ms vs 53–70, courier 41–51 ms vs 41–57, catalogue 80–82 ms vs 85–92, gift page 37–53 ms vs 42–49. Requests per second: 1,669–1,872 vs 1,609–1,838, 1,253–1,389 vs 1,168–1,318, 1,324–1,376 vs 1,253–1,308, 1,276–1,459 vs 1,201–1,315. Within the runs' own spread.
  - **Tests:** 1,502 of 1,502 (164 files) in CI; on the first try there the app-shell browser file did not start within its 15-minute limit (the same happens now and then on main's code, last seen on 4 December) and, while it hung, one test each in the AI-prompts and Stripe checkout files failed; all three passed on the automatic second try, and passed here run together and on their own. The hang itself is not yet explained. New tests cover the removed packages, the fixed versions, the image updates, the headers on the rate limiter's reply and the unguessable names. No page changed, so nothing new to look at in a browser.
  - **Dependency audit:** `npm audit`: 0 vulnerabilities (development tools included).
  - **Security scan:** Checkmarx One through its API, all engines. Main before: 412 findings (7 critical, 103 high). This release's code: 338, of which the 214 code, 26 infrastructure, 5 package and 1 secret findings are marked not exploitable with reasons (test fixtures, fixed sentences mistaken for leaked secrets, settings the updater and proxy need, two lint-only packages with no fixed version). Still open: 1 code finding fixed here (it clears on the next scan) and 91 base-image findings, which are in npm's own files (deleted from the shop image) and in parts of Caddy 2.11.9 the proxy does not use; they could not be marked through the API and no newer Caddy exists. Repository settings the scan also lists (branch protection, code review, fuzzing, a best-practices badge) are the owner's to decide.

## BUH-02.49.00 — 2026-11-17 06:00 UTC · [#84](https://github.com/cxsmtp/buh/pull/84)

- **The shop dresses up for festivals.** Asked by the owner: "I don't see any festival theme except a small banner". During a festival the shop now hangs a garland of the festival's own motif under the header (diyas for Diwali, crescents for Eid, the flag for National Day, snowflakes for Christmas…), with small lights that twinkle softly; shows the whole greeting large, with how near the festival is ("In 15 days", "Tomorrow", "Celebrating now"); puts the link to the festival's gifts inside that greeting; gives the top of the page a warm glow in the festival's colour; marks the start of the pieces with a small ornament; and repeats the greeting at the foot of the shop. The top of the shop is no taller than before, so the first pieces still show on the first screen. It follows the same festival calendar as before, in light and dark, English and Arabic.
- **You choose how festive.** Settings → Festival themes → **How festive the shop looks**: **Festive** (the new look, on by default) or **Subtle** (the one slim line as before).
- **Respectful and gentle.** Days of remembrance stay calm whatever you choose. Nothing moves on a phone set to reduce motion, the decorations are skipped by screen readers, and they never make the page wider than the screen.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds, nothing else running). p95, branch vs main: home page 90–128 ms vs 90–126, courier 92–106 ms vs 86–100, catalogue 128–182 ms vs 139–175, gift page 77–96 ms vs 144–195. Within the runs' own spread; the decorations are drawn in the browser, so the server does no more work.
  - **Tests:** 1,502 of 1,502 (164 files). The first version of this look failed the two "top of the shop is short" tests (the first piece started at 633 px of 800 on a laptop and 665 of 812 on a phone, a complaint the owner made before about the old banner); it was redesigned to take no more room than the slim line did, and those tests pass unchanged. New: `test/festive-look-e2e.test.mts` (6, at 375 and 1280 px). Looked at in screenshots: light, dark and Arabic on a phone, and a laptop. Not checked: every one of the festivals' greetings on a narrow phone (a long greeting may wrap onto two lines).
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependency added or changed.
  - **Security scan:** not run for this release (the Checkmarx connection needs signing in again). By hand: no new route; the one new setting (`festiveLook`) is checked on the server against its two values; the decorations are drawn in the page (no image, script or address from outside).

## BUH-02.48.00 — 2026-11-16 06:00 UTC · [#83](https://github.com/cxsmtp/buh/pull/83)

- **Only one proxy after a server restart.** After restarting the server, the HTTPS proxy kept as a fallback from the last update started again beside the current one, so two proxies answered on ports 80 and 443 (reported by the owner after a reboot; the shop itself kept working). The updater now stops a fallback proxy it finds running, at every check, and where the engine allows it the fallback is set not to start with the computer.
- **Status.**
  - **Benchmark:** not run: only the updater's script and its test changed; the shop's own code is the same as BUH-02.47.00.
  - **Tests:** the updater's 53 tests pass, with a new one that failed before the fix (a running fallback proxy is stopped, the current one untouched, and nothing is done when it is already stopped). The full suite runs in CI before anything is published.
  - **Dependency audit:** no dependency changed.
  - **Security scan:** not run for this release (the Checkmarx connection needs signing in again); the change is two `docker` commands on a container the updater itself created.

## BUH-02.47.00 — 2026-11-14 12:30 UTC · [#82](https://github.com/cxsmtp/buh/pull/82)

The gaps the three review releases had left open, closed.

- **Your password for the settings that move money.** Saving bank details, payment (Stripe) keys, SMS or email settings, restoring an earlier version of them, and inviting an accountant now need your password again, unless you signed in within the last 10 minutes.
- **No Save button overwrites another device.** Couriers, Branding, Bank, SMS, phone check, the announcement bar and the theme now also refuse to save over a change made elsewhere, reload, and tell you. A setting the shop refuses as you leave Settings is shown on the tab you moved to.
- **Stock of a removed size.** When an order is cancelled for a size its product no longer has, the pieces are not put back on sale under a size nobody can see: the order's history and the audit log say how many to count by hand.
- **Phone-size buttons everywhere on an order.** The WhatsApp, bank transfer, invoice, payment-moved, history and photo-deal boxes have full-size buttons on a phone and stay compact on a computer.
- **Arabic all the way through.** Every refusal a customer can see (field checks, limits, card start, phone check, order lookup, screenshot upload, chat) is in Arabic in the Arabic shop; chat notices are in the customer's language and the chat helper answers Arabic questions about delivery, payment, returns, care, offers and sizes from your own answers.
- **Lighter photos on phones.** The shop serves each of your photos in the size the screen needs (240, 540 or 1080 px) instead of one large file; the copies are made on demand, kept in a rebuildable cache outside backups, and the original is served if a copy can't be made.
- **Back closes Track Order and the photo sheets** like the bag and checkout; texts sent on WhatsApp use your shop's name; search-engine links and the product feed are only built from the shop's own address.
- **Stronger sign-in and pages.** Passwords are stored six times harder to guess and still work after a rollback (your other devices are signed out once at your next sign-in). Pages built per request (the hub, pay, deal, product, tracking, terms) no longer allow inline scripts; the prebuilt home, category, gift and offline pages still do, because building them per request made the home page five times slower.
- **Housekeeping.** Old technical records (Stripe notices, seen chat mail) are pruned daily; the shop's container log is size-limited; a restricted Stripe key that can read but not cancel no longer leaves card orders waiting forever; the hub warns when the shop is behind a proxy without `TRUST_PROXY=1`; Settings → Versions shows how to make the shop come back after a server restart until it has been seen to.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds, nothing else running). p95, branch vs main: home page 68–122 ms vs 57–104, courier 78–90 ms vs 60–72, catalogue 119–141 ms vs 112–147, gift page 126–158 ms vs 121–142. The courier lookup's slower tail was measured again on its own (4,000 requests, 3 rounds each): p95 51–62 ms vs 47–62 and 897–1084 vs 1007–1227 requests per second, so a few per cent at most, from the request gate now counting proxy headers; the health check and public settings measured the same as main.
  - **Tests:** 1,496 of 1,496 (163 files, `scripts/ci-test.mjs`). The colour-contrast walk first failed 14 of 58: it saves payment keys late in a 12-minute run, which now needs the owner's password; the test gives it. The invoice browser test was made to follow the invoice it made (the order list is redrawn after each change since BUH-02.46.00). New: 6 test files and additions to the updater, Stripe and sign-in tests. Not verified: real Stripe.js, Google Pay and Firebase under the new page policy (stubs only); the photo resizer inside the Alpine image (the original is served if it can't run); the Arabic wording by a native speaker.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities. No dependency added; the photo copies use `sharp`, which Next.js already brings.
  - **Security scan:** Checkmarx One, all engines, twice. On BUH-02.46.00's code: 61 findings, none new in the shop's code; the 8 new ones were two medium OpenTelemetry issues inside Caddy 2.11.8's image, fixed here by Caddy 2.11.9 (pinned by digest). On this release: 59 findings, 1 new: an unpinned `apk add` in the proxy's Dockerfile (pinned here). What remains is not in the shop's code and has no fix to apply: zlib in the Alpine base (upgraded at build time already), undici inside the Node 26.13.1 image (only reachable by code that passes its own certificate check to `fetch`; the shop does not; Checkmarx lists no fixed Node image), other base-image packages, fake keys in test files, and infrastructure-file notes marked not exploitable earlier (the updater needs the engine socket).

## BUH-02.46.00 — 2026-11-14 10:00 UTC · [#81](https://github.com/cxsmtp/buh/pull/81)

Third of three releases fixing what the production-readiness review found: the Admin Hub and the shop your customers see.

- **Every order can be found.** The hub now always shows every open order however many there are (it used to stop at the newest 500), has a search box for any order by number, name or phone, Delivered and Cancelled filters, and "load more". The sales figure, badges and to-dos are counted on the server over all orders.
- **Easier on a phone.** Order buttons, filter chips and chat buttons are full finger size on a phone and stay compact on a computer. Customers open in a proper sheet with their whole history, the right payment names, search and paging. The hub no longer re-downloads everything every minute while it is connected live.
- **Two devices no longer overwrite each other.** Saving a product or a setting that was changed meanwhile (on your other device, by Picture studio) is refused with a clear message and your changes are kept on top of the current version; an old editor draft asks before it is applied instead of quietly bringing back old prices.
- **Nothing invented on a product.** A product can have no weave, and a new one starts with no weave, fabric or thread count until you choose them; the AI's guess is offered as a suggestion, never published. New products carry no rating.
- **Safer stock and catalogue changes.** A new size starts with 0 pieces, not 1; removing a size that has stock, "Sold out", and deleting a category ask first; a category still in use can't be deleted; Move up/down moves within the list you see; the marketplace export never leads with an AI picture when labelling is off.
- **Checkout that doesn't leave customers stuck.** The close button is off while an order is being placed; bag limits show in the bag, not after the whole form is filled; the saved bag survives a failed first load; an update while the shop is open offers "Reload" instead of a blank error page; the Back button closes the bag or checkout instead of leaving the shop; the wallet button says when it includes the card fee.
- **Arabic checkout and accessibility.** The delivery box and order refusals are shown in Arabic; dialogs keep keyboard focus inside them; the address fields are named for screen readers; messages appear beside the field instead of in pop-ups.
- **Honest wording.** The shop's promise lines, the bag and checkout mention only the emirates and ways to pay you offer; claims like "handcraft" and "replies within minutes" are gone unless your own settings say so. Shared mobile connections are refused less easily (12 unconfirmed orders per connection, was 4).
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds, nothing else running). p95, branch vs main: home page 68–81 ms vs 71–114, courier 54–68 ms vs 64–75, catalogue 114–118 ms vs 118–132, gift page 134–150 ms vs 127–153. Requests per second: home 1026–1147 vs 973–1084, catalogue 963–1031 vs 910–928.
  - **Tests:** 1,426 of 1,426 (157 files, `scripts/ci-test.mjs`). One file (the app-install browser tests) hung on its first run while three other builds were loading the machine and passed on the runner's own second run. New: 6 test files (hub orders, inventory and settings, storefront; unit and browser at 375 and 1280 px, English and Arabic). Existing tests changed where they asserted the old behaviour (a guessed weave, sizes starting at 1 piece, an old chat answer). The Arabic wording was not checked by a native speaker.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependency added or changed.
  - **Security scan:** Checkmarx One could not run (its connection needs signing in again; the owner will reconnect it now that the fixes are in). By hand: three new owner-only routes (order search, customers page, a customer's orders), each `requireAdmin`, query fields allow-listed and length-capped, errors through `handleRouteError`; values bound in SQL. Not done from the review: photo sizes per screen (srcset), Arabic for the chat assistant and the search-engine landing pages, small buttons inside the WhatsApp, bank and invoice boxes on an order, and the version check on the Couriers, Branding, Bank and SMS save buttons.

## BUH-02.45.00 — 2026-11-14 09:00 UTC · [#80](https://github.com/cxsmtp/buh/pull/80)

Second of three releases fixing what the production-readiness review found: keeping the shop up, backed up and told when something is wrong.

- **A shop that can't read its database is never switched to.** The health check now fails when the database can't be read, so an update that would leave checkout broken is rolled back instead of going live, and a shop that breaks later is restarted and reported. A database that failed to open once is opened again on the next request.
- **Nothing is published without its tests.** Every release now runs the whole test suite before the images are published; until now only the build was checked.
- **Restore in one command, safely.** `podman exec beautifuluaehome-updater sh /updater/updater.sh restore <backup file name>` stops the shop, restores the backup, and starts the shop again; the data as it was is kept aside. The restore tool now refuses to run over a shop that is still running (orders placed afterwards used to be lost). The backup email and the "database check failed" alert give this command.
- **Backups can't fill the disk and stop.** Local backups are also kept by size (at most a quarter of the disk, the newest three always), and when there is no room the oldest go until there is. One record the spreadsheets can't read no longer stops a backup: the database is always in it.
- **You are told.** What the updater raises (rolled back, the shop did not start, the registry login expired) is emailed to you, and so is an updater that has gone silent. A failed copy to S3 storage is reported and no longer counts as "a copy off the server". An alert or daily summary that could not be emailed is sent again within the hour. Phone codes left in test mode on a real shop are reported.
- **Stripe edge cases.** A dispute (chargeback) is flagged on its order and emailed. A refund notice that arrives before the payment notice is no longer lost. A payment that arrives after its order was cancelled is flagged. Unpaid card orders are closed when Stripe refuses the saved key, instead of waiting forever. Forged posts can no longer crowd out Stripe's real notices.
- **After an outage, customers get an hour more to confirm.** Orders whose time to confirm on WhatsApp ran out while the shop was down are no longer cancelled the moment it starts.
- **Shorter pause at an update.** The updater tells the shop it is about to be replaced, and the shop ends its open live connections within 2 s instead of holding the stop for up to 25 s; the proxy waits up to 60 s for the new copy.
- **Privacy and access.** The proxy log no longer keeps working tracking, receipt or photo-deal links, or the chat's key. A password-reset link is only ever built from the shop's own address. Shoppers no longer receive stock codes, camera originals, AI prompts or (never shown) ratings. An address that only ends in a slash after decoding no longer slips past the admin door's "unknown address" answer.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds twice; other work was running on the same machine). p95, branch vs main: home page 75–96 ms vs 58–88, courier 57–83 ms vs 58–98, catalogue 93–122 ms vs 93–159, gift page 62–79 ms vs 57–90. Requests per second: home 1047–1186 vs 893–1173, catalogue 821–1116 vs 1017–1134. The home page's tail is a few ms above main's range in two of three rounds; nothing in this release is on that path (the health check's database read is one query), so it is taken as the machine's load.
  - **Tests:** 1,364 of 1,364 (151 files; `scripts/ci-test.mjs`, two at a time). One test failed twice and was a real fault in this release, fixed before merging: ending live connections on the stop signal kept the shop from stopping at all (the offline-page test starts and stops a shop), so they now end on the updater's mark instead. Two updater tests list the exact steps and gained the new one. New: `test/production-review-b.test.mts` (10), and tests in the backup, updater, Stripe and phone-check files. Not covered by a test: closing unpaid card orders when Stripe refuses the key, and the paid-after-cancel flag (read only).
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependency added or changed.
  - **Security scan:** Checkmarx One could not run (its connection needs signing in again; the owner will reconnect it after these fixes). By hand: no new route; the updater's `restore` takes a plain file name only (no path, checked before anything is stopped) and runs the restore with no network; the backup password is passed by name, never logged. Not done, from the review's low findings: a nonce-based content security policy, asking for the password again when saving payment or bank settings, and a stronger password hash (an older version could not read it after a rollback).

## BUH-02.44.00 — 2026-11-14 08:05 UTC · [#79](https://github.com/cxsmtp/buh/pull/79)

First of three releases fixing what the production-readiness review found: money, checkout and shipping.

- **Money stays right when plans change.** Correcting the amount of an order from a photo keeps the extra to collect, and is refused once the courier has been told what to collect. A payment moved onto another order comes back to the paid order if that order is cancelled, so it can be refunded or used again. A refund can no longer send back money that was already moved to another order. Moving a payment twice by a double tap moves it once. An extra to collect can't be added to a card order that is not paid yet, and a bulk order already paid in cash is not collected again by the courier.
- **Checkout never thanks a customer for the wrong order.** If a customer starts paying one way and then confirms another way (or with other items), the shop makes a new order instead of showing "Thank you" for the first, unpaid one. A photo-deal order sent twice gets its order back instead of "this link has expired".
- **Handed over in person, safely.** A booking the courier never answered counts as booked: the hub asks you to check the courier's portal first. Nothing is cancelled with Jeebly for a handover that would be refused anyway, and a booking that comes back after a handover is flagged.
- **Courier bookings.** Cancelling an order whose tracking number you typed in for another courier now flags it to cancel in their portal. A cancelled order no longer shows the customer a tracking number. Jeebly gets whole parcels, kilograms rounded up, and the street before the landmark. Same-day delivery is not offered on Sundays, when nothing is collected.
- **Unpaid bank transfers.** Sending out a bank-transfer order that is not marked paid now asks "send it out anyway?" and records your answer, on the status buttons and when booking the courier.
- **The camera works for scanning.** The live shop's security headers blocked the camera, so "Scan an item" and "Scan to check" only worked by typing. The hub's own pages may now use it.
- **No sample products in a real shop.** A new shop from the published image starts empty; the four sample products are only for demos and tests. **Your shop still has them (prod-01 to prod-04) on sale: remove them in Inventory if they are not yours to sell.**
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds; other work was running on the same machine, so the spread is wide and equal for both). p95, branch vs main: home page 87–108 ms vs 93–188, courier 84–115 ms vs 94–162, catalogue 102–134 ms vs 114–207, gift page 81–120 ms vs 74–90. Requests per second: home 796–976 vs 737–944, catalogue 985–1113 vs 647–1041. Nothing in this release touches those paths.
  - **Tests:** 1,347 of 1,347 (151 files, run file by file; 4 files needed a second run: two tests expected the old behaviour (landmark before street, the credit route's old size cap) and were updated, one did not allow for Jeebly's real sandbox answering "the keys were refused", and the version page had been built before this entry existed). New: 16 tests in `test/production-review-a.test.mts`, each failing before its fix. Not covered by a new test: the refund after a partial move (the amount sent to Stripe), checked by reading only.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependency added or changed.
  - **Security scan:** Checkmarx One could not run (its connection needs signing in again; the owner will reconnect it after these fixes). By hand: no new route; the credit route's new `key` is allow-listed and checked (8–80 letters, digits, dashes); every new refusal goes through `HttpError`, and each money or courier change is audited before it is reported.

## BUH-02.43.00 — 2026-11-13 07:56 UTC · [#76](https://github.com/cxsmtp/buh/pull/76)

- **QR stickers for the inventory.** Inventory → **QR stickers** makes a PDF of stickers, 40 to an A4 sheet (4 across, 10 down, 52.5 × 29.7 mm: the common ready-made sticker sheet): one per piece in stock (or one per design and size), for the whole inventory or one category, starting at any sticker on a part-used sheet. Each has a QR code, the stock code in large letters, the name and the size.
- **Any phone opens the item.** The QR code is the item's own shop link with its size, so any phone camera opens it in the shop; it never holds the Admin Hub's private link.
- **Scan an item.** Inventory → **Scan an item** uses the phone's camera (or the stock code typed in): it shows the item's photo, size and how many are in stock, and the open orders waiting for it.
- **Scan to check an order.** On an open order, **Scan to check** opens the camera: each sticker scanned is ticked off against the order's items, design and size; one that is not in the order is flagged at once ("Not in this order: put it back"); "All checked: ready to pack" when every piece is there. Stock is not touched by scanning.
- **Shorter order buttons.** "Print Shipping Label" is now **Print label** and "Change tracking number" **Change AWB**, so the new **Scan to check** fits and an order's buttons stay on one or two lines.
- **Updates without a dropped request (blue/green set-up).** Since Node 26, replacing the shop in the blue/green (Compose) set-up could leave the old copy waiting the full 25 s to stop and cut off a couple of requests still on it. The updater now tells the old copy it is being replaced first; Caddy moves every request to the new copy within 2 s, and the old one then stops at once. The single-container set-up (the VPS) stopped quickly already and is unchanged.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds, both on Node 26.13.1). p95 within the runs' spread of main: catalogue 91–103 ms vs 92–100, gift page 56–62 ms vs 154–173, courier 59–69 ms vs 65–71, home page 55–59 ms vs 63–97.
  - **Tests:** 1326 of 1328 in the full run, file by file; the 2: the order buttons took a third line at 1280 px with Scan to check (labels shortened above; passes), and the install-offer position measured while it was still rising into place (the test now waits for the 0.28 s rise; passed 3 times in a row; the earlier "no cause found" in BUH-02.42.00 was this). New: QR codes decoded back to their links with jsQR; the routes and the screens at 375 and 1280 px; the health probe while draining; the updater drains before it stops. CI: the blue/green test failed once (2 requests cut off while the old copy hung 25 s before it was stopped): fixed above, and the test now also fails if the old copy takes more than 10 s to stop.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; added qrcode 1.5.4 and jsqr 1.4.0 (both pinned, a year old), @types/qrcode for development.
  - **Security scan:** Checkmarx One could not run (its connection needs signing in again). By hand: both routes are the owner's (`requireAdmin`), read only, their options allow-listed and checked (ids, category, copies, start; a scan is parsed to a product link or a stock code, anything else refused); a sticker holds only the public product link.

## BUH-02.42.00 — 2026-11-13 06:52 UTC · [#75](https://github.com/cxsmtp/buh/pull/75)

- **Confirmed on WhatsApp: one line.** Once an order is confirmed, its WhatsApp box is a single line (who, when, the phone and small buttons); "Send confirmation & tracking link" is no longer offered once the order is delivered.
- **Payment received: one line.** A bank transfer marked received is a single line with the amount, reference, time, the screenshot and "Tell the customer"; the private pay link and on-request note, no longer needed once paid, are left out.
- **No empty "use it on another order" box.** The box for moving a payment to another order shows only when there is an order to move it to (or a move to show), as one line.
- **Update test paced.** The blue/green update test now paces its load (about 200 requests a second): on a fast test machine it opened so many connections that the machine ran out of ports and counted those as failed requests, though the shop answered every one it received.
- **Google Drive set-up: quick ticks stay ticked.** Ticking two steps of the Google Drive set-up quickly could show one as not done again (the answer to the first save came back last and replaced the screen); now only the latest answer is shown and the saves reach the server in order.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds, both on Node 26.13.1). p95 within the runs' spread of main: catalogue 88–98 ms vs 99–103, courier 59–71 ms vs 60–67, home page 54–85 ms vs 51–70; the gift page (untouched here) 156–191 ms vs 155–162, its tail varying round to round in both.
  - **Tests:** all passed. The full run: the first batch 238 of 238; the rest run file by file (after one batch stalled in the Drive set-up test) 1081 of 1084, the 3 being the Drive set-up race fixed above, with a test that fails before the fix and passes after (twice, with the Drive tests). The install-offer test failed once in the stalled batch and passed in the file-by-file run; no cause found. CI: the blue/green test failed once from the runner running out of ports (paced, above), then passed.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependencies changed.
  - **Security scan:** Checkmarx One could not run (its connection needs signing in again). Screen changes only, plus the CI test's pacing; no route or data change.

## BUH-02.41.00 — 2026-11-12 10:47 UTC · [#74](https://github.com/cxsmtp/buh/pull/74)

- **Node.js 26 LTS.** The shop now runs on Node.js 26.13.1 (the long-term-support line, with security fixes until 2029) instead of 24; nothing changes in how it looks or works.
- **Why now.** On 26.13.0 a refused oversized request made the connection drop, so the next request through the proxy failed; 26.13.1 with Next.js 16.4.6 keeps it open (checked on the built app, and again by CI on the real image).
- **Next.js 16.4.6.** The web framework moves from 16.4.3 to 16.4.6 (bug and security fixes in the 16.4 line).
- **Photo deal edit.** After saving an edit, the list of links now shows the new price at the same moment as the "Link ready" note (it briefly showed the old one).
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds). Note: this test machine's own Node is 22, so main ran on Node 22 and this release on Node 26.13.1 (the live shop runs main on Node 24). Node 26 was faster in every scenario: p95 catalogue 93–119 ms vs 144–150, gift page 53–66 ms vs 169–191, courier 68–78 ms vs 89–96, home page 57–68 ms vs 78–141; about 40% more requests per second.
  - **Tests:** 1322 of 1322 passed on Node 26.13.1 (in six batches, each with its own temporary folder). The first full run lost its results to a full test disk (backups refused to run) and to Node 26's new default test output; the second run had one failure, the photo-deal edit above (the list refreshed after the note), fixed here and passed 3 times in a row with the photo-deal browser tests. CI ran the connection check on the real Node 26 image: passed.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; next and eslint-config-next 16.4.3 → 16.4.6, nothing else.
  - **Security scan:** Checkmarx One could not run (its connection needs signing in again). The image base moves to a newer, supported Node line; the code change is the photo-deal list refresh above.

## BUH-02.40.00 — 2026-11-10 18:57 UTC · [#73](https://github.com/cxsmtp/buh/pull/73)

- **Handed over in person, even when booked.** Every open order now has **Handed over in person**, also one already booked with Jeebly: the shop first cancels the Jeebly booking with Jeebly (so nobody comes to collect it), then marks the order delivered with the cash taken. If Jeebly can't be reached or refuses, nothing changes until you confirm you cancelled it in the Jeebly portal yourself; no label is needed.
- **A compact order card.** All of an order's buttons (tracking, receipt, label, WhatsApp, handed over, dispatched, cancel) sit in one line, the invoice and photo-deal rows are one line each with small pictures, and the extra white space is gone.
- **Edit a photo deal link.** Until the customer orders, **Edit** on a link changes its pictures (remove, keep, add), what it is, for whom, pieces, the price, the ways to pay and how long it works; the link stays the same. A customer who opened the page before a price change is asked to reload at checkout, so nobody pays a price they didn't see.
- **Photo orders tab.** Orders shows only the latest 3 photo deal links; **See all** opens the new **Photo orders** tab with every link and every order from a photo, which then follow the normal order steps.
- **Security updates.** The mail library (nodemailer) is updated to 10.5.0, which fixes an address-parsing flaw that could send an email to a different address than the one checked; and the updater and proxy images now install zlib 1.4 (the shop's own image already did), past the build flagged by CVE-2026-4738.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds); p95 within the runs' spread of main (catalogue 123–141 ms vs 122–150, gift page 81–97 ms vs 165–179, courier 69–90 ms vs 79–90, home page 75–91 ms vs 72–124): only owner screens and owner routes changed.
  - **Tests:** 1322 of 1322 passed in the full run (in six batches, each with its own temporary folder, so the test machine's disk could not fill up again). `invoices-e2e` failed once in an earlier spot run and passed in every run after, including the full run; the cause of that one failure is not known.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; nodemailer 10.3.1 → 10.5.0 (below).
  - **Security scan:** Checkmarx One (SAST, SCA, KICS, containers, secrets): no new finding in the code. Two outside ones published today were fixed here (above); on the fixed commit, 63 findings (13 critical), none new: nodemailer is gone, and the zlib one is still counted against the base images as published (the scan reads them before the build; the images built here carry zlib 1.4). The rest are the ones known since BUH-02.36.00 (test fixtures, S3 field-name false positives, Node 24 image advisories with no fix).

## BUH-02.39.00 — 2026-11-06 09:31 UTC · [#72](https://github.com/cxsmtp/buh/pull/72)

- **A5 at home, A4 when away.** A5 stays the label paper for printing at home (the print button is unchanged). Every label now also has **Away from home: A4 PDF (2 per sheet)**: one landscape A4 sheet with two full-size A5 labels side by side and a dashed cut line down the middle, for a printer that only takes A4 (such as one that prints what is emailed to it). Print at 100% and cut in half.
- **Label as a PDF.** The label window also has **Label PDF** at your home paper (on a Jeebly booking, **Packing slip PDF**), a file to save, share or print.
- **Email A4 to printer.** Add your printer's own email address (Epson Connect, HP ePrint) in Couriers → **Printer email**, and labels show **Email A4 to printer**: the shop emails the A4 PDF there and it prints wherever the printer is. For a Jeebly booking, **Email Jeebly label to printer** sends Jeebly's own label. Each send is audited; nothing is sent, or claimed as sent, when the shop's email is not set up.
- **All labels at once.** When orders are booked and waiting for dispatch, Orders shows **All labels PDF (A5)**, **All labels A4 PDF (2 per sheet)** and **Email all to printer (A4)**, for up to 40 parcels at a time, oldest first. A4 can also be chosen as the home paper in Couriers → Label paper.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating, 3 rounds); p95 within the runs' spread of main (catalogue 140–160 ms vs 150–159, gift page 84–91 ms vs 175–184, courier 85–86 ms vs 88–100, home page 86–93 ms vs 92–99): only owner buttons and an owner route changed.
  - **Tests:** the full run had 1171 of 1305 pass; the 134 failures came from the test machine's disk filling up (the shop answered 507 "no room" to uploads). All 17 affected files were run again one by one with room to spare: every test passed, after updating the label print-CSS test to the A5 + A4 rule. The new label tests (PDF, email, route, 375 and 1280 px) pass.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependencies changed.
  - **Security scan:** Checkmarx One could not run (the scanner connection needs signing in again). By hand: the route is the owner's (`requireAdmin`), the body is capped at 4 KB with three allow-listed fields, order ids match a fixed pattern (at most 40), the printer address is only the one saved in Couriers (never from the browser), and every send is audited.

## BUH-02.38.00 — 2026-11-06 04:37 UTC · [#71](https://github.com/cxsmtp/buh/pull/71)

- **Handed over in person.** Any open order not booked with a courier (a photo order, a shop order, a bulk order still to deliver) has **Handed over in person**: for an order the customer collected or you brought by hand, it is marked delivered at once, with no courier, and the order shows when and by whom.
- **Cash taken at the hand-over.** For cash on delivery it asks first, then records the cash due as received and the order as paid (or, if you say the cash is not received yet, delivered and still unpaid); a card order only once Stripe says paid; a photo order only once its amount is confirmed; an order booked with the courier only after that booking is cancelled.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating); p95 within the runs' spread of main (catalogue 148–161 ms vs 139–149, gift page 79–87 ms vs 159–171, courier 77–110 ms vs 86–101, home page 82–98 ms vs 81–99): only an owner button and route changed.
  - **Tests:** 1308 of 1308 passed in the full run.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependencies changed.
  - **Security scan:** Checkmarx One: 59 findings (9 critical), the same as BUH-02.37.00, nothing new. The route is the owner's, capped at 1 KB, its two fields allow-listed; the cash is worked out on the server in fils and the change audited in the same transaction.

## BUH-02.37.00 — 2026-11-05 21:54 UTC · [#70](https://github.com/cxsmtp/buh/pull/70)

- **Bulk orders, invoiced.** Money → Invoices → **New bulk invoice**: type in an order you took outside the shop (a hotel, a company, a reseller) with the customer (company and TRN optional), the item lines, delivery, a discount, the date of sale and how it was paid; **Make invoice** makes a numbered invoice from exactly that data.
- **Counted in your sales.** A bulk order counts in Sales and Money → Reports on its date of sale, like any order; it waits in Orders when it is still to be delivered. It never changes stock (use Inventory → "Sold offline" for pieces that left it), and one tap never makes two.
- **Every bulk invoice in one list,** with Open PDF, Email, WhatsApp and Regenerate; your accountant can open them, read-only.
- **A more beautiful invoice.** A dark header band with a gold monogram and your legal name, cards for the invoice details and the customer, a payment strip, an items table in light stripes, the total in a dark box, a PAID, DUE or PAY ON DELIVERY badge and a thank-you line; every invoice, already issued ones included.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating). Catalogue p95 108–124 ms (main 119–125), gift page 114–127 ms (main 125–131), courier serviceability 58–86 ms (main 67–80), home page 70–77 ms (main 69–87).
  - **Tests:** 1302 of 1302 passed in the full run; the files touched by the security fixes after it pass again (13/13).
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependencies changed.
  - **Security scan:** Checkmarx One on this release: its first scan found 7 new findings, all in what this release added (sample keys and a sample password in its tests, a non-crypto fallback for the invoice's save key), and all fixed; the final scan is back to BUH-02.36.00's 59 (9 critical), nothing new. The new route is the owner's (the accountant reads), size-capped at 64 KB, every field allow-listed and checked on the server, amounts in fils, one key one invoice.

## BUH-02.36.00 — 2026-11-05 20:27 UTC · [#69](https://github.com/cxsmtp/buh/pull/69)

- **The shop in Arabic.** Shoppers whose phone or computer is set to Arabic get the whole shop in UAE Arabic, right to left (browsing, product page, bag, checkout, tracking, WhatsApp confirmation, payment, help chat); a switch at the top, before the bag, changes the language and is remembered. Messages that reach the owner stay in English.
- **Arabic product words.** The product editor has an Arabic name, short and full description, and **Translate to Arabic** fills them from the English through AI writing (nothing invented, nothing saved until you save). Empty fields show the English, and the shop's search finds Arabic names.
- **Terms & Conditions.** A new page (/terms), linked from the footer and the checkout, in English and Arabic, with your legal name, trade licence, address and contact filled in from Settings. It covers orders, payment, delivery, made-to-order pieces, no returns or exchanges for change of mind (personal, hygiene-sensitive bedding) and the 48-hour remedy for damaged, faulty or wrong items that UAE consumer law requires. Have a UAE lawyer review it before relying on it.
- **Jeebly in Money.** Money → Courier shows, per Jeebly shipment, its status, the cash Jeebly collected on delivery, what Jeebly paid out to you (amount, date, reference) and what it charged; totals show what is still with Jeebly, and a delivered order whose COD differs from what it should collect is flagged. Each charge is a courier expense (Courier & delivery, paid to Jeebly), once per AWB. It all comes from Jeebly: its replies, which the shop checks every 15 minutes (past shipments too), and the statement or COD report CSV you download from the Jeebly portal (previewed first; a corrected figure updates the expense and keeps its history).
- **Invoices: the extra charge, and Regenerate.** The extra you add when booking the courier is now a line on the invoice, and a part-paid order's invoice shows what was paid and what is left to pay on delivery (reported: a card-paid order with AED 10 extra showed the right total but no line for it; invoices already issued show it too). **Regenerate** makes an invoice again from the order and settings as they are now, with the same number and issue date; the PDF says "Revised" and the earlier version is kept (not for a VAT tax invoice or a cancelled order).
- **Sales counted once.** The hub's top figure is now **Sales**, counted as Money → Reports counts them: no cancelled or unpaid card orders, less refunds (it used to add up every order's total, cancelled ones too). A paid order's money moved onto another order is counted once, on that order, in the hub and in Reports.
- **A compact order card.** Steps that are done (confirmed on WhatsApp, photo amount confirmed, invoice made) take one short line with small buttons; the address and items sit on one line each; changing a confirmed amount or phone number is one tap away.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating). Catalogue p95 89–147 ms (main 144–158), gift page 118–148 ms (main 141–150), courier serviceability 55–78 ms (main 69–96), home page 55–80 ms (main 78–139).
  - **Tests:** 1293 of 1295 passed in the full run; the 2 misses were this release's compact order card hiding a confirmed order's phone number, now shown again (small), and those files pass (12/12).
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependencies changed.
  - **Security scan:** Checkmarx One (SAST, SCA, IaC, containers, secrets, API): 121 findings (31 critical) before, 59 (9 critical) after. Fixed: the HTTPS proxy on caddy 2.11.8 (its HTTP/2 flaw; the port-binding capability now set in the image, which CI caught), the updater on docker CLI 29.9.3, and key-shaped test strings built at run time. Left, none a gap: test-only sample values, two names the secret rule reads as a key (no key is in the code), and Node 24 image issues with no fixed Node 24 yet (the critical one only affects a custom certificate check, which the shop does not use).

## BUH-02.35.00 — 2026-11-05 19:10 UTC · [#68](https://github.com/cxsmtp/buh/pull/68)

- **Edit an order before its label.** **Edit order** on any order not yet booked with the courier: the customer's name, mobile, email and full address, and for a cash order also each item's quantity and price (0 removes it) and the delivery charge.
- **Everything follows.** The stock moves with the quantities, and the total, what the courier collects and the parcel weight are worked out again; a changed mobile keeps the old number in the order's history, so Track Order still finds it.
- **Safe amounts.** A card-paid, transfer-paid or invoiced order keeps its amounts (its details can still change); once the courier is booked the order is locked.
- **Recreate a cancelled cash order.** **Recreate order** on a cancelled cash-on-delivery order makes a new confirmed order with the same customer, items and prices, takes the stock again (or says which piece sold out), and links the two orders; then edit it before booking.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating). Catalogue p95 123–156 ms (main 142–176), gift page 123–208 ms (main 195–231), courier serviceability 92–109 ms (main 91–120), home page 89–147 ms (main 106–150).
  - **Tests:** 1273 of 1274 passed in the full run; the miss was this release's own browser test (a confirmation box answered after its window closed); fixed so the answer can't outlive the window, and it passes twice in a row (4/4).
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependencies changed.
  - **Security scan:** the two new routes are the owner's only (size-capped, every field allow-listed and checked on the server); amounts are worked out on the server in fils; the stock moves in the same transaction; both changes are audited before they are reported done.

## BUH-02.34.00 — 2026-11-05 18:14 UTC · [#67](https://github.com/cxsmtp/buh/pull/67)

- **See which key is saved.** Saved courier (Jeebly, Eco Express), SMS and Stripe keys now show their last 4 characters ("••••WXYZ saved"), like the AI keys; passwords stay fully hidden, and a short key shows nothing.
- **A second place for your backups.** Settings → System & backups → **Second backup place**: each encrypted backup is also copied to your own storage bucket at Cloudflare R2, Backblaze B2 or Amazon S3, keeping the newest 30 (you choose), so a copy is safe even when Google Drive disconnects.
- **Test it in one tap.** **Test the connection** writes a small file in the bucket and removes it, and says plainly what is wrong (a wrong key, no such bucket, no permission).
- **Kept private.** The secret key stays on the server (never in a backup, a log or the browser); only encrypted backups are sent, and only with a backup password.
- **Orders from a photo in one place.** Orders → **Orders from a photo** now has the customer upload page's switches (on/off, its link, the home banner, card payment) right next to your own deal links.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating). Catalogue p95 130–137 ms (main 127–138), gift page 149–158 ms (main 143–163), courier serviceability 67–74 ms (main 68–84), home page 72–95 ms (main 90–125).
  - **Tests:** 1262 of 1266 passed in the full run; the 4 misses (the Google Drive wizard at 375/1280 px and after connecting, and one dark-look screen) timed out under load and pass when run on their own (7/7, 27/27).
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no new dependencies (the S3 signing is built in).
  - **Security scan:** the new backup routes are the owner's only (size-capped, allow-listed); the bucket's secret stays in its own server file, never in a backup, a log or the browser; the endpoint is checked as a public https address at each use and connections refuse private addresses; only encrypted backups are sent.

## BUH-02.33.00 — 2026-11-05 12:30 UTC · [#66](https://github.com/cxsmtp/buh/pull/66)

- **Extra to collect when booking the courier.** The booking box has **Extra to collect (AED)**, 0 by default, with an optional reason: for money still to take from the customer, even on a paid order. It is added to the order's total, the courier is booked to collect it, and the label shows it.
- **See what the courier collects before you book.** Under the field, the box says exactly how much the courier will collect (or "Nothing to collect: prepaid").
- **Use a payment on another order instead of refunding.** A paid order (card or bank transfer) shows **Use it on another order**: choose the customer's other order (same customer listed first) and the amount, and tap Move. The paid order is cancelled (its pieces back on sale), and the other order's courier collects that much less.
- **Safe by design.** Never more than was paid or more than is due, never twice, and not once an order is with the courier; what moved is no longer offered as a refund, and both orders show the move.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating). Catalogue p95 149–178 ms (main 147–188), gift page 172–195 ms (main 156–199), home page 97–114 ms (main 104–108, one round 81). Courier serviceability looked slower in two mixed rounds, so it was run alone 4 rounds each: p50 54–65 vs 58–74 ms, p95 94–104 vs 92–113 ms, the same as main.
  - **Tests:** the full `npm test` passed: 1257 of 1257.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependencies changed.
  - **Security scan:** the new route is the owner's only, with a 256-byte allow-listed body; amounts are checked and worked out on the server in fils; both orders and the audit entry are written in one transaction; nothing is moved or refunded twice.

## BUH-02.32.00 — 2026-11-05 11:53 UTC · [#65](https://github.com/cxsmtp/buh/pull/65)

- **PDF invoices for customers.** On a confirmed order, **Make invoice (PDF)** issues its invoice, numbered INV-2026-000001 onwards in order of issue and never reused; then **Open PDF**, **Email to customer** (the PDF attached) or **Send on WhatsApp** (its private link).
- **Made for UAE rules while you are not VAT-registered.** The invoice shows your legal name, trade licence (when set), address, the customer, the date of issue and supply, the items, delivery and total, and says plainly that no VAT is charged and it is not a tax invoice; with VAT switched on, the order's tax invoice is the PDF instead.
- **An electronic invoice.** It is made by the shop (no printing or signing), says it is valid without a signature, and the customer can open it again any time from its private link; Arabic names print correctly.
- **Fixed once sent.** An invoice keeps what it said when issued, even if you change the order or your settings later; a cancelled order's invoice says it was cancelled.
- **Optional invoice details.** Settings → Store & contact → On invoices: legal name, trade licence number and issuing authority, all optional.
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating). Home page p95 78–109 ms (main 82–135), catalogue 140–158 ms (main 141–201), courier serviceability 78–85 ms (main 82–95), gift page 158–162 ms (main 159–189).
  - **Tests:** 1248 of 1250 passed in the full run; the 2 misses were the Versions screen tests, because that build was made just before this entry was written (no notes for the new version yet); on a fresh build they pass (16/16).
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no new dependencies (the PDF writer is built in; the DejaVu fonts are bundled with their free licence).
  - **Security scan:** the new routes follow the shop's rules (owner-only issue/send with a 256-byte allow-listed body; the accountant may only open the PDF; the customer's link is made from the server's key, 404 until issued, limited per address, no-store, no-referrer, the browser's PDF viewer only).

## BUH-02.31.00 — 2026-11-05 10:32 UTC · [#64](https://github.com/cxsmtp/buh/pull/64)

- **Photo deals: you fix the price.** In Orders → **New photo deal** you add the pictures (up to 12), what it is, the price with delivery and the ways the customer may pay (card, cash on delivery, bank transfer), and get a private link with a **Send on WhatsApp** button.
- **The customer can't change the rate.** The link shows your pictures and the fixed price; the customer only adds the address and pays, and the shop charges the deal's price whatever the page sends.
- **One order per link.** A used link closes (an unpaid card try that is cancelled opens it again); you can stop a link, and it expires after the days you chose (7 by default).
- **No "Confirm amount" for deals.** The order arrives with your price already confirmed, so the label and courier booking are ready straight away.
- **Order from your photo: up to 8 photos, and a card switch.** Settings → Store & contact → Order from your photo has **Card payment on this page**, so you can keep card off where the customer types the amount.
- **Confirmation message with a tracking link.** After **Confirmed on WhatsApp**, the order's **Send confirmation & tracking link** button opens WhatsApp to the customer with their order number and a private link that shows the order and the courier's tracking at any time, without the phone number; the courier update message and the order emails carry the same link.
- **"Confirmed" means confirmed.** Track Order now shows an order you confirmed on WhatsApp as confirmed instead of "pending confirmation".
- **Status.**
  - **Benchmark:** no failed requests in any round (main first, alternating). Courier serviceability p95 89–101 ms (main 93–106), home page 92–113 ms (main 102–117), catalogue 154–177 ms (main 153–169). The gift page looked 10 ms slower at the median in the mixed run; run alone 4 rounds each it matched main (p50 72–88 vs 74–85 ms, p95 105–130 vs 104–128 ms).
  - **Tests:** 1241 of 1242 passed in the full run; the one miss (Google Drive connect at 375 px, a screen this release does not touch, "728px wide" under load) passes when run on its own (twice). An earlier run failed 29 tests because the test machine's disk was nearly full (the shop rightly refuses photo uploads under 1 GB free); after freeing space they pass.
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependencies or images changed.
  - **Security scan:** new routes follow the shop's rules (owner-only admin routes with size-capped, allow-listed bodies; private links stored only as hashes or made from the server's key; pictures sandboxed, no-store, no-referrer); no new dependencies for the scanner.

## BUH-02.30.00 — 2026-11-03 20:20 UTC · [#63](https://github.com/cxsmtp/buh/pull/63)

- **"Last step" checklist after ordering.** An order that still needs the customer's WhatsApp message now shows "Almost there". It ticks what is done (pieces, address, payment) and leaves one open box: **Last step: confirm on WhatsApp**, with a glowing **Tap to confirm →** button and the time left to send it.
- **The same on every order type.** Cash on delivery, bank transfer, card and orders from a photo all get it, and Track Order uses the same "Last step" heading and glowing button.
- **No confetti until it is done.** The celebration plays only when nothing is left to do, so the screen no longer looks finished before the WhatsApp step.
- **Shipping label shows your legal name.** The "From" line now prints the pickup name you entered in Settings → Couriers (your exact legal name and address) instead of "Beautiful UAE Home"; the shop name is used only when no pickup name is set.
- **Status.**
  - **Benchmark:** no failed requests in any round. Run with main first, branch p95 was 80–90 ms on the gift page (main 91–108 ms) and 92–115 ms on the home page (main 89–99 ms). Run with the branch first, the gift page tail was slower (170–212 ms), which came from build order, not this change.
  - **Tests:** 1227 of 1229 passed in the full run; the 2 that timed out under load (Android install offer, expenses at 1280 px) pass when re-run on their own (21/21, 7/7).
  - **Dependency audit:** `npm audit --omit=dev`: 0 vulnerabilities; no dependencies or images changed.
  - **Security scan:** no new code paths for the scanner; the BUH-02.29.00 Checkmarx results still apply.

## BUH-02.29.00 — 2026-11-03 17:19 UTC · [#62](https://github.com/cxsmtp/buh/pull/62)

- **Pelshapel ix.** Dripel oo wexmone guwexab gumomo moquo ribel wex oooo fe belgune oofelo cravinlo belcrate.
- **Pelquo.** Mimi moquolo mi bel shaabnax ruoo ixjuka ru ri lomi tor zonru strunmi va.

## BUH-02.28.00 — 2026-11-03 13:24 UTC · [#61](https://github.com/cxsmtp/buh/pull/61)

- **Rutorab rufe.** Cra ooru nemo zonnaxru gujuix gurubel va nebel tete.
- **Zonkava.** Fefe nevinquo vaoodri rivin juwex lo te abju strunva.

## BUH-02.27.00 — 2026-11-02 08:53 UTC · [#60](https://github.com/cxsmtp/buh/pull/60)

- **Naxzon riply.** Te gusha lofe kaixsha oo ru craru naxmo ne.
- **Zon.** Ixne quo jumoka nax toroo quo pelsha tor morizon.

## BUH-02.26.03 — 2026-11-02 08:16 UTC · [#59](https://github.com/cxsmtp/buh/pull/59)

- **Va vamo.** Lonedri plyoo zonvinoo oo ixju sha.
- **Lovaix.** Sha tenax ka crawexpel naxte kasha kaply shafesha rika zonri vinte driix teoo wexstrun.

## BUH-02.26.02 — 2026-11-02 07:00 UTC · [#58](https://github.com/cxsmtp/buh/pull/58)

- **Oo ab.** Peloosha dri plycra vawexlo wex ne nelostrun wex pel pel juquo wexwexka.
- **Rurupel.** Wex drika ix va rinevin quopelzon quosha drijuply mi.

## BUH-02.26.01 — 2026-10-29 09:53 UTC · [#52](https://github.com/cxsmtp/buh/pull/52)

- **Crastrunka ply.** Pel shashastrun jutor tor cramopel pelbelzon vane.
- **Ju.** Vaply plyguab belnax wexri pel ixabte.

## BUH-02.26.00 — 2026-10-24 06:15 UTC · [#51](https://github.com/cxsmtp/buh/pull/51)

- **Wexshanax strunwexquo.** Plyva runevin ruab strunplygu kashava netorfe zonritor ju.
- **Wexgucra.** Lo strunte mi jumo plyfe lopelju ne quo kadri wexguzon.

## BUH-02.25.01 — 2026-10-23 23:18 UTC · [#50](https://github.com/cxsmtp/buh/pull/50)

- **Vinvinpel naxab.** Cragu strunnaxbel ply tor plyfeoo wex.
- **Vin.** Pelabte misharu jucra rimitor crazonvin ne zonjuvin zongu vin te plypelru fe pelix.

## BUH-02.25.00 — 2026-10-23 20:10 UTC · [#49](https://github.com/cxsmtp/buh/pull/49)

- **Belva vinvinri.** Plywexva zonzon wexvin wex crava feju shabel.
- **Gupel.** Nelo rustrunbel ruply mojuquo ab shaix jurigu ju peltor.

## BUH-02.24.03 — 2026-10-23 · [#48](https://github.com/cxsmtp/buh/pull/48)

- **Plywexwex ne.** Shaab ookari feguquo strunmo beltorva quoruvin feoo.
- **Zonmooo.** Tezon ridri tor strunnaxbel zon struntormo nax naxgu fe.

## BUH-02.24.02 — 2026-10-21 16:10 UTC · [#47](https://github.com/cxsmtp/buh/pull/47)

- **Plyvinwex kafenax.** Ju oozon mibelpel shari va ooju mone mocrasha nax negusha.
- **Kaixvin.** Mone gu vinrimo ka vava vin.

## BUH-02.24.01 — 2026-10-21 11:00 UTC · [#46](https://github.com/cxsmtp/buh/pull/46)

- **Strun vinquo.** Vin zonvinmo pel vinfe pelcra ka nefemi torju oorufe ricra.
- **Torix.** Riplystrun fe naxixwex naxfe nax fe naxzonstrun neabru vinka pelquotor.

## BUH-02.24.00 — 2026-10-21 10:00 UTC · [#45](https://github.com/cxsmtp/buh/pull/45)

- **Tor mi.** Va belnax vinnax ix bel lo dri rustrun.
- **Ixjumi.** Riri ab wex dricra gupel wextorzon gu gu plyka ri crastrun abix oopelne.

## BUH-02.23.02 — 2026-10-21 08:45 UTC · [#44](https://github.com/cxsmtp/buh/pull/44)

- **Fe oo.** Kawex vaquo plymine cra belzonply nebel lori vin tor sha oodrite.
- **Mivami.** Kadrioo kazonfe lo guvinnax te quolo pel fedribel peltenax cracra.

## BUH-02.23.01 — 2026-10-21 06:00 UTC · [#43](https://github.com/cxsmtp/buh/pull/43)

- **Riab nezonru.** Shamo ju lo quostrunri va tequo ixvate.
- **Ka.** Zonix ripel mostrunpel ix quopel wex jusha oo tenax pelcraka.

## BUH-02.23.00 — 2026-10-21 09:00 UTC · [#42](https://github.com/cxsmtp/buh/pull/42)

- **Oolo riix.** Tetesha plyoovin vinvinoo belbel rifesha pelkawex lo riri ju ab sha.
- **Teju.** Pelloju dri gutor fe belmodri mi dri gufe ab momo vinnevin pelkane guka.

## BUH-02.22.00 — 2026-10-20 23:30 UTC · [#41](https://github.com/cxsmtp/buh/pull/41)

- **Ixtorcra cra.** Ju wexvasha pel wex fetor feri va.
- **Quodri.** Lova kava oooosha ristrun nax zonplymo ply pel zon lo lofe vinripel pel.

## BUH-02.21.00 — 2026-10-20 23:00 UTC · [#40](https://github.com/cxsmtp/buh/pull/40)

- **Beldrimo shazon.** Juju pel vaquo mocra te fe vafe.
- **Crapeloo.** Guix tortormo vin zonka torix torstrun rikasha zonplyri toroolo.

## BUH-02.20.00 — 2026-10-20 22:00 UTC · [#39](https://github.com/cxsmtp/buh/pull/39)

- **Tor oo.** Ab tewex oo zon ply shastrun vami zonply naxstrunquo ixka pelnaxnax.
- **Riri.** Motewex naxbeldri wex moteab vingu kava.

## BUH-02.19.00 — 2026-10-20 18:30 UTC · [#38](https://github.com/cxsmtp/buh/pull/38)

- **Ixply quo.** Zonpeltor rustrun gu dribelsha tedrimi driru te ju shate lo.
- **Ka.** Neablo shanaxquo femivin crabel tefemi fe cravin.

## BUH-02.18.01 — 2026-10-20 14:45 UTC · [#37](https://github.com/cxsmtp/buh/pull/37)

- **Fe zontorgu.** Wexrife riru pelne ka ri lo tor kavafe te.
- **Strunzonzon.** Feva jushami zonabix riply juvagu kaoo strun oobeloo.

## BUH-02.18.00 — 2026-10-19 21:40 UTC · [#36](https://github.com/cxsmtp/buh/pull/36)

- **Mizon neshaply.** Wexbelri vin sha jupel tetor loquone.
- **Quolobel.** Vinzon beltorsha shaquo crakabel strunzonnax oo drilo fe lo crawexix mistrunpel rine mizontor.

## BUH-02.17.00 — 2026-10-19 21:00 UTC · [#35](https://github.com/cxsmtp/buh/pull/35)

- **Wexfe plyoo.** Shaquoab mo lodriquo pelab ri strunva bel febelte kakasha gu ka crarune ixvaquo.
- **Oogu.** Belab nedrife abvawex va ju gumo ixkaju quo.

## BUH-02.16.00 — 2026-10-19 09:30 UTC · [#34](https://github.com/cxsmtp/buh/pull/34)

- **Quo cra.** Quo wexixmi lo tevinix neriquo mi naxmovin vinixzon abmiply cra zon.
- **Femi.** Torwex ix ne ix ne shaabwex drinax lodriwex.

## BUH-02.15.00 — 2026-10-19 06:10 UTC · [#33](https://github.com/cxsmtp/buh/pull/33)

- **Teab crawexne.** Peltor ka cra nerimi lo abvawex lonecra pel sha vinriru abcra torstrun ru.
- **Pelne.** Guplyne oozonab vinte quo tegufe strunshasha torri beloodri.

## BUH-02.14.00 — 2026-10-19 08:40 UTC · [#32](https://github.com/cxsmtp/buh/pull/32)

- **Vagu feruab.** Wexoocra vin vin gu zon lowex ab plytorbel ixri mitorlo kagu oocraru ix mi.
- **Naxtor.** Teoo bel oovinvin ka teshator naxmi ru gute gustrunzon vaka lodrilo zonab pel tequo.

## BUH-02.13.00 — 2026-10-19 03:50 UTC · [#30](https://github.com/cxsmtp/buh/pull/30)

- **Quo lote.** Ru cralo tormo miix ixferu wexwex wexjusha kavinte ristrun temi kamivin.
- **Ri.** Vin crapelcra ix guab pelkalo ab ixmi tor wexnax miva vawexstrun struntorpel strunri kagu.

## BUH-02.12.00 — 2026-10-19 03:08 UTC · [#29](https://github.com/cxsmtp/buh/pull/29)

- **Fe micraka.** Ab va abmiquo wexmo strunpelquo shane.
- **Ju.** Ne bel cratemo minepel kagu strunoonax kadridri wexrustrun.

## BUH-02.11.00 — 2026-10-18 22:44 UTC · [#28](https://github.com/cxsmtp/buh/pull/28)

- **Justrun lo.** Vari rujupel mi quoabmi juwex vinshavin ab netelo driri abpelwex guoo abkafe juritor shari.
- **Junaxab.** Sha vinnax dri fe vamidri mi strunteab rilone mo.

## BUH-02.10.00 — 2026-10-18 22:17 UTC · [#27](https://github.com/cxsmtp/buh/pull/27)

- **Rinecra vin.** Ru belplyvin strun wexlori wex kastrun neshaquo shadri fe gu zonnax.
- **Ply.** Tor vinmomo ne craab mo bel pelwex quo torix vamo.

## BUH-02.09.01 — 2026-10-18 20:17 UTC · [#26](https://github.com/cxsmtp/buh/pull/26)

- **Wextor minefe.** Juteru gumi sha quoshapel abte mobeloo cra.
- **Pelstrunix.** Loquolo gute kate driply quoju ab naxplyply.

## BUH-02.09.00 — 2026-10-18 18:08 UTC · [#25](https://github.com/cxsmtp/buh/pull/25)

- **Ixgu plynax.** Cramigu fe strun mi ru quoruri.
- **Ri.** Abmo zon zonteka mo ab miru bel nepel gubeldri sha.

## BUH-02.08.00 — 2026-10-17 19:36 UTC · [#24](https://github.com/cxsmtp/buh/pull/24)

- **Strunfelo misha.** Cra naxvaquo shadripel strunvin bel te lo wex.
- **Quoshanax.** Fegu mostrun vinrinax mi wexdri rinaxsha vinstrun vinquo guoo.

## BUH-02.07.00 — 2026-10-16 19:35 UTC · [#23](https://github.com/cxsmtp/buh/pull/23)

- **Craplyoo mo.** Driab plyplyju drigu neoofe wexbel ix mi ab oonaxstrun varuju jutorka ix ne.
- **Pelfe.** Naxwex torfe ix drisha kashami shateix cra.

## BUH-02.06.00 — 2026-10-16 17:36 UTC · [#21](https://github.com/cxsmtp/buh/pull/21)

- **Morubel quo.** Crabelru naxwex ruwexpel ix bel shaoodri ix shaixmi oo driruwex driply.
- **Valo.** Rufemo kamodri ju lowex june pelshaix drinaxru vinnaxvin quooopel ne pelgu mivin plyju vazonka.

## BUH-02.05.00 — 2026-10-16 14:30 UTC · [#11](https://github.com/cxsmtp/buh/pull/11)

- **Shaoori loquo.** Mi pelbello ju mivanax lostrunte lopel.
- **Lovin.** Quomi nezon rucra pelplywex naxpel nekavin mo quo.

## BUH-02.04.00 — 2026-10-15 23:17 UTC · [#10](https://github.com/cxsmtp/buh/pull/10)

- **Ri sha.** Ru variru nax naxsha vinte juvaply gudrizon cra pel kawextor.
- **Vin.** Kaquozon feva nestrun migumi rinax junax mo naxka lote dricrawex ply mi.

## BUH-02.03.02 — 2026-10-15 21:13 UTC · [#9](https://github.com/cxsmtp/buh/pull/9)

- **Abab lomi.** Nenax ply tor movinzon oodri ab gu vin wexoo naxka ab torgu drife rite.
- **Cra.** Fete tor ply shastrun wexbelply naxoova migu teri bel torvasha ply.

## BUH-02.03.01 — 2026-10-15 20:50 UTC · [#8](https://github.com/cxsmtp/buh/pull/8)

- **Tor ne.** Ab ix vami jupelfe ju juka gudrilo ixnaxru.
- **Naxvingu.** Bel shane pel juoolo strun te vinwex ooru te fegu miva.

## BUH-02.03.00 — 2026-10-15 13:41 UTC · [#7](https://github.com/cxsmtp/buh/pull/7)

- **Zonnax mo.** Strun strunte rivinstrun dri bel misha neri vin strunix rupel.
- **Abne.** Jupelcra momo strun dri mo te peljustrun.

## BUH-02.02.00 — 2026-10-15 11:06 UTC · [#6](https://github.com/cxsmtp/buh/pull/6)

- **Pelmozon plycra.** Kaquo strunfe ixnaxzon mi oodri plykasha va cragu.
- **Pelzon.** Quote kava drine jucra naxloix belmo abva wex pel.

## BUH-02.01.00 — 2026-10-15 10:49 UTC · [#5](https://github.com/cxsmtp/buh/pull/5)

- **Cra tor.** Naxdrife ix oojudri wexgu loju lominax bel vinquogu ixstrun vane.
- **Vinri.** Gunaxtor bel moplybel driguwex abrute plyte bel.

## BUH-02.00.00 — 2026-10-15 10:20 UTC · [#4](https://github.com/cxsmtp/buh/pull/4)

- **Plyzondri quozon.** Crapelsha vacra vamomo ix kawexdri pel ribel loquo juwex wex.
- **Necra.** Wex riwex ka risha naxnax lo quocra quowex oosha crari sha juwex beltevin abvapel.

## BUH-01.02.00 — 2026-10-15 07:19 UTC · [#3](https://github.com/cxsmtp/buh/pull/3)

- **Vator neshator.** Belnax temoka plyvinstrun shagu ju ootorlo zontor fe necra te pel struncra nestrun belmo.
- **Vane.** Quozonte quoabvin abkanax sha movinpel ixriva.

## BUH-01.01.00 — 2026-10-14 19:58 UTC · [#2](https://github.com/cxsmtp/buh/pull/2)

- **Nezon wex.** Rugu ixdri nax zon ix wexpel fe loixtor pelnax quoguwex.
- **Dri.** Zonfe teju vinbeldri ne gujuzon mistrun rubelwex plymo.

## BUH-01.00.00 — 2026-10-14 17:55 UTC · [#1](https://github.com/cxsmtp/buh/pull/1)

- **Ply fe.** Kari va abju va abgu strun.
- **Bel.** Shakasha rutor ne torix pelguva rubelpel rizonix shadriju fetorsha zonru riquo rurustrun.
