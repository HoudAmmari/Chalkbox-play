# Chalkbox Play

Your own hosting site for Chalkbox Games.

A teacher who bought a Chalkbox game drops the file on the site, gets a 6-digit PIN,
and students play by typing the PIN. No student logins, nothing to install.

- **Teacher:** drop the game (`.html`, or the `.zip` from TPT) into the cartridge console → choose how long it stays open → give an email → get a PIN, a link and a QR code.
- **Student:** open the site → type the PIN → play. Students are never asked for an email.
- **You:** one Netlify site, plus a private page with your growing list of teacher emails. No database to run, no build step.

## Put it online (about 10 minutes)

The site needs its two functions, and **Netlify's drag-and-drop upload does not deploy functions.**
Use one of these instead.

### Option A: Netlify CLI (no GitHub needed)

You need [Node.js](https://nodejs.org) 20 or newer. In this folder:

```
npm install
npx netlify-cli login
npx netlify-cli sites:create
npx netlify-cli deploy --prod
```

The last command prints your site address.

### Option B: GitHub

1. Put this folder in a new GitHub repository.
2. In Netlify: **Add new site → Import an existing project**, pick the repository.
3. Leave every setting as it is (they come from `netlify.toml`) and press **Deploy**.

### Check it works

Open your site, press **Try it with our sample game**, host it, then type the PIN on your phone.
If the page says "Hosting isn't switched on for this site yet", the functions did not deploy: use option A or B, not drag-and-drop.

### Switch on your email list page

In Netlify: **Site configuration → Environment variables → Add a variable**, name `ADMIN_KEY`, value: a long password you make up.
Deploy again, then open `yoursite/admin` and type that password. See "Teacher emails" below.

### Give it your address

In Netlify: **Domain management → Add a domain**, for example `play.yourdomain.com`.
Then tell buyers about it in each game's START_HERE file and in your TPT descriptions
("Host this game for your class at play.yourdomain.com").

## Make it yours

| What | Where |
| --- | --- |
| Logo | Replace `public/brand/logo-mark.svg` with your real logo (same file name, square). The one included is a placeholder drawn from your pencil-joystick idea. |
| Colors and fonts | The first lines of `public/styles.css`. Fonts are Lilita One and Nunito, bundled in `public/fonts/`. |
| Wording | `public/app.js` (plain text in the page templates). |
| Sample game | `public/sample/chalk-sums-sample.html`. Swap in one of your free demos if you like. |
| Store link | `STORE_URL` at the top of `public/app.js` and `netlify/lib/core.mjs`. |

## Teacher emails (your own audience)

Teachers type their email on the "Set up your game" screen. It is saved only when their game goes live, one record per teacher.
Students are never asked for one.

- **See and download the list:** open `yoursite/admin`, type your `ADMIN_KEY`, press **Download the list (CSV)**.
  The CSV has email, first and last hosting date, number of games hosted, last game, country and how they agreed.
  Import it into an email tool (MailerLite, Kit, Brevo and others accept CSV) and send from there, so every email
  carries an unsubscribe link and your postal address.
- **Remove someone:** the **Remove** button on the same page. Do this when a teacher asks.
- **How teachers agree** (`EMAIL_MODE`):
  - `required` (default): no email, no hosting. The form says plainly that hosting is free for teachers on the
    Chalkbox Games email list, what they will receive, and that they can unsubscribe any time.
  - `optional`: the email box is optional and only saved if the teacher ticks "Email me new Chalkbox games and freebies".
    This is the safer choice if many of your teachers are in the EU or UK, where marketing email needs a freely given opt-in.
  - `off`: never ask.
- **Send new emails straight to your email tool** (optional): set `SUBSCRIBE_WEBHOOK` to a URL and each new teacher is also
  POSTed there as JSON (`email`, `game`, `country`, `at`, `source`). Works with Zapier, Make or any tool with an incoming webhook. Not tested against a specific provider.
- Set `CONTACT_EMAIL` and the footer tells teachers where to write to have their email removed.

This is not legal advice. Rules for marketing email differ by country; check them for where your teachers are.

## What it costs to run

Prices below are Netlify's published credit rates when this was built (December 2026): Free plan 300 credits a month,
production deploy 15 credits, bandwidth 20 credits per GB, web requests 2 credits per 10,000, function compute 10 credits per GB-hour.
Accounts opened before 4 September 2025 are on older plans with different limits. Check netlify.com/pricing for today's numbers.

What one student costs, measured on this site: about 82 KB of pages and fonts (7 requests, then cached), 2 function calls,
and the game itself. Games travel gzip-compressed. Bandwidth is about 80% of the bill, so game size is what matters.

| Game size on the wire | One class (25 students + teacher) | Classes a month on Free (300 credits, 2 deploys) | On Personal ($9, 1,000 credits) |
| --- | --- | --- | --- |
| 0.5 MB | about 0.5 credits | about 580 | about 2,100 |
| 1 MB | about 0.7 credits | about 380 | about 1,350 |
| 2 MB | about 1.2 credits | about 225 | about 800 |

These are estimates from the rates above, not a bill. They assume each function call runs for about a quarter of a second
with 1 GB of memory, and a 45-minute lesson with the teacher's screen open. Ways the site already keeps this low: games are compressed before upload,
students make only 2 function calls, the QR and unzip code load only for teachers, and the teacher's screen checks for new
students every 4 seconds only while they are arriving, then eases off to once a minute.

To stay near free: deploy rarely (each production deploy is 15 credits), keep games lean (compress big images and audio inside them),
and watch **Usage & billing** in Netlify. The Free plan has a hard limit; move to Personal before a busy month rather than after.

## Which files can be hosted

There is no purchase lookup on TPT, so the site checks the file instead. Three levels, your choice:

1. **Default: it must be a Chalkbox game.** The file has to contain your store link
   (`teacherspayteachers.com/store/chalkbox-games`), which every Chalkbox game has. The teacher also ticks
   "I bought this game and I'm sharing it with my own students". Free demos pass this check too.
2. **Stricter: official files only.** Set `GAME_HASHES` and only your exact, unedited files can be hosted:
   ```
   npm run hash -- path/to/Game_One.html path/to/Game_Two.html
   ```
   Paste the printed value into Netlify (**Site configuration → Environment variables → GAME_HASHES**) and redeploy.
   Add the new hash each time you release or update a game. Leave demos out to make hosting buyers-only.
3. **Optional: a hosting code.** Set `HOST_CODES` (for example `CHALK-2026`) and print the code in each
   START_HERE file. Teachers must type it before hosting.

Settings (all optional):

| Variable | Default | Meaning |
| --- | --- | --- |
| `MAX_FILE_MB` | 15 | Biggest game file |
| `MAX_HOURS` | 720 | Longest a game can stay open (30 days) |
| `GAME_HASHES` | off | Comma-separated SHA-256 of official files |
| `HOST_CODES` | off | Comma-separated hosting codes |
| `GAME_MARKER` | your store link | Text a file must contain. Set to empty to switch the check off |
| `EMAIL_MODE` | required | Teacher email: `required`, `optional` or `off` |
| `ADMIN_KEY` | off | Password for your email list page at `/admin` |
| `SUBSCRIBE_WEBHOOK` | off | URL that receives each new teacher email as JSON |
| `CONTACT_EMAIL` | off | Shown in the footer for "remove my email" requests |
| `RATE_SALT` | built in | Any random text; keeps rate-limit keys private |

## What is stored, and for how long

Everything lives in Netlify Blobs, inside your Netlify site.

- The game file (gzip-compressed), its title and its closing time.
- Teacher emails, until you remove them. Never student emails.
- A marker for each device that joined, and the first name **only if** the teacher switched names on.
- Small counters that slow down PIN guessing.

Games are deleted when their time is up, or straight away when the teacher ends them. A daily clean-up removes leftovers.
There are no accounts, no cookies, no analytics and no ads. Sounds are generated in the browser (no audio files) and the speaker button in the header mutes them. The teacher's key stays in the teacher's browser;
"Copy your private teacher link" moves it to another device.

## Good to know

- **A PIN is a classroom convenience, not copy protection.** The game is sent to each student's browser, like any web page.
- **Games run in a locked-down frame.** They cannot read this site's data, and the site's security policy stops hosted pages from loading anything from other websites. Chalkbox games are fully self-contained, so they are unaffected.
- **Saves:** a game's saved settings and progress stay on the device it was played on.
- **Limits:** one request can carry about 6 MB on Netlify, so files travel in 2 MB parts. Your Netlify plan sets how much storage and how many function calls you get; check your usage page once classes start using it.
- **PIN guessing** is rate limited per network (schools share one address, so the limit is generous).

## Run it on your computer

```
npm install
npm run dev:lite     # http://localhost:8888, games kept in memory, same code as the live site
npm test             # checks the hosting rules
npm run dev          # the real Netlify dev server (needs netlify-cli)
```

## What's in the folder

```
netlify.toml                 site settings, redirects, security headers
netlify/functions/api.mjs    every /api/* request (Netlify Function)
netlify/functions/cleanup.mjs  daily clean-up (scheduled function)
netlify/lib/core.mjs         all hosting rules: PINs, uploads, checks, joins, expiry
public/                      the site: index.html, styles.css, app.js, fx.js (sound, sparkles, console), fonts, logo, sample game
tools/                       dev-lite server and the hash tool
test/                        automated checks for the hosting rules
```

## How it was tested, and what wasn't

- 11 automated checks on the hosting rules, email list and compression (`npm test`).
- The real function and real Netlify Blobs code, run locally with the Netlify CLI: 57 browser checks of the full
  teacher-to-student flow, email capture and the owner page in Chrome at desktop and phone sizes, plus a 4 MB, 3-part game sent up and back byte-for-byte.
- **Not tested:** a live deploy on Netlify's servers, real iPads/Safari, the sounds by ear (they were built and triggered, not listened to), `SUBSCRIBE_WEBHOOK` against a real email tool, and a real Chalkbox game file
  (none was available while building; the sample game follows the same one-file, 1280×720 format).
  Host one of your real games first and play it through once before you tell buyers.

Fonts: Lilita One and Nunito (SIL Open Font License). QR codes: qrcode-generator (MIT). Unzip: fflate (MIT).
Licenses are in `public/fonts/` and `public/vendor/`.
