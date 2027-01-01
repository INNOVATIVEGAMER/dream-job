<div align="center">

<img src="build/icon.svg" alt="Dream Job icon: a white briefcase on a black rounded square" width="88" height="88">

# Find. Apply. Get referred.

**Dream Job** finds jobs on seven job boards, applies to them, builds a referral path at each company, and keeps your tracker current from your Gmail. All with your own Claude Code, in your own Chrome.

[![Apache 2.0 license](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)
[![macOS 12 or later](https://img.shields.io/badge/macOS-12%2B-000000?logo=apple&logoColor=white)](#get-started)
[![Runs on Claude Code](https://img.shields.io/badge/runs%20on-Claude%20Code-D97757?logo=claude&logoColor=white)](https://claude.com/claude-code)
[![Status: in development](https://img.shields.io/badge/status-in%20development-orange)](https://github.com/INNOVATIVEGAMER/dream-job/issues)

[Get started](#get-started) · [Job boards](#job-boards) · [The risks](#read-this-first-the-risks) · [Your data](#your-data) · [Contributing](CONTRIBUTING.md)

</div>

<br>

<img src=".github/assets/readme-hero.png" alt="The Dream Job tracker on Applied: the pipeline from Found to Offer down the left, Mode and Experience filters on, and 35 of 63 companies with their work mode, years asked, size, score and the people reached at each">

## Get started

There's no download yet, so build it once:

```bash
git clone https://github.com/INNOVATIVEGAMER/dream-job.git
cd dream-job
pnpm install
node node_modules/electron/install.js
pnpm dist:mac:local
```

Drag **Dream Job** from `release/mac-arm64` (Apple silicon) or `release/mac` (Intel) into Applications, and open it. Setup takes a few minutes: it checks Claude Code, reads your resume, asks what you're looking for, and has you sign in to each board in the app's own Chrome.

You need macOS 12 or later with Google Chrome, Claude Code signed in with `claude auth login` (a Claude plan or an API key), Node.js 22 or later with pnpm, and your resume as a PDF.

## Seven boards. One hunt.

Tell it the roles you want. It searches, reads every posting, and keeps what fits.

<img src=".github/assets/readme-hunt.png" alt="A finished hunt: added 27 and discarded 99 across LinkedIn, Wellfound, Instahyre, JSGuruJobs, OnlyFrontendJobs, Work at a Startup and Weekday, with each step and the reason each posting was ruled out">

Each posting is scored 1 to 10 against your profile. The years a job asks come from the posting's own words, and anything ruled out lands in Discarded with the line that ruled it out. **[See the boards →](#job-boards)**

## Pick the jobs. It applies.

Up to 5 at a time, from your resume and your saved answers.

<img src=".github/assets/readme-apply.png" alt="The Found tab with five jobs at four companies picked, and a bar to apply to them, send connection requests, refresh connections, check the postings, set a status or discard them">

Easy Apply, the boards' own forms, and company career sites. It fills in each form and sends it without stopping. You can watch the form fill in and change an answer before it goes, and what went out is kept with the job.

It doesn't ask about pay, contract type or city: picking a job settles that. A question you answered on an earlier application is answered the same way. On a careers site it signs in with your Google account, or makes an account with your email and a password it keeps locked with your keychain, reads the code the site emails you, and writes a cover letter as a PDF where one is asked for. The job's page shows how it signed in, with the password a click away, so you can log in there later. If you already have an account there, it uses the site's "forgot password" to set a new one, once: your old password for that site stops working.

What only you can do is listed under **Left for you** in the tracker, right below Found: a CAPTCHA with the rest of the form filled in, a question with no saved answer, a page it can't read. Press Apply on one of those and it stops for you at that step only.

## A referral path at every company.

It finds who you know, connects with who you don't, then asks in your own words.

<img src=".github/assets/readme-referral.png" alt="The Ask for a referral window at a company: the job, the three people connected there picked, the people not connected yet greyed out, and a preview of the saved message as it will be sent">

Blank connection requests to up to 10 new people per company, never with a note: people who do the same kind of work, those who lead them, and a few recruiters. Nobody is asked until the app is sure which LinkedIn page is the company's. Once they accept, your saved referral message goes word for word to the people you pick. No ask goes out for a job more than a year past your experience, or where a recruiting firm doesn't name who is hiring.

It reads what they write back on LinkedIn: who referred you, who will, who has left, and whether the job is filled. When someone asks you something, a reply is written from your saved answers and waits on the job's page: you change it or what is attached if you like, and press Send. A job a recruiter offers goes through the same checks as one a hunt finds. Scams are marked, and never answered.

A new job at a scaleup or a large company isn't applied to at once, since an application sent first can keep a referral from counting. It waits in Asking first, five days unless you set another number: requests go out the day it is found, and people are asked as they accept. When someone is helping it waits up to fourteen. A referral link is applied through as soon as it comes. With nobody able to help, or a day before the posting closes, it is applied to as usual. Startups are applied to the same day, and Apply now skips the wait.

While someone is helping, the job sits in Following up, with what is open, whose move it is and by when. The date is the one they gave, or five days after the last message. When it passes with no word, a follow-up is written from that chat for you to send, two at most. Meanwhile nobody new there is asked about the job.

When a company emails you a link because someone referred you, the app applies through that link and says who referred you. If the company already has your application, nothing is withdrawn: it writes a message asking the person to add their referral to it. You can say so yourself, before it tries.

## Or let it run every day.

Set a time in Settings, Daily routine, and it does the whole search on its own, without asking you.

It checks your email, sees who accepted your requests, reads the replies on LinkedIn, sends your referral message, hunts, applies to every job it found, and sends connection requests at those companies. Referral messages are spread out: companies take turns, two a day at most each. Requests stop at the number you set, or when LinkedIn says you reached its limit.

It is off until you turn it on. The app has to be open: with the routine on, the installed app opens when you log in and stays open with its window closed. It can have your Mac wake itself a minute before, as long as the lid is open; macOS asks for your password once. If the Mac is asleep or offline at the time, it starts once it is awake and online, later the same day. If it falls asleep or the internet drops partway, the routine waits and then goes on.

## Funded startups. Before the job is posted.

It reads new YC batches and funding news, keeps the startups that could hire you, and writes to the people who run them.

Any startup that builds its own software is kept, whatever its field, because all of them need a product built. Say what kinds of company are closest to your work and which you skip: a funding hunt scores each startup 1 to 10 for how close it is, so the closest are written to first. Anything ruled out keeps the line that ruled it out. Star the ones to come back to, and filter by star, amount raised, location and score. For the ones you pick, it finds the founders and whoever leads your department, with an address only when a page shows one, or shows the pattern another address there follows. Every email waits for you: read it, change it, approve it or skip it. Approved emails go from your Gmail a few a day, with your resume. Someone with no address gets a blank LinkedIn request, and the message once they accept. Replies and bounces come in with the email check, which also writes the one follow-up for you to approve.

## Your tracker, kept current.

A pipeline from Found to Offer, moved on by your Gmail.

<img src=".github/assets/readme-tracker.png" alt="A job page at Referred: four people asked about it and where each ask stands, one marked Referred, and the history from the first asks to the referral">

The email check reads your newest emails and moves jobs on: rejections, interviews, offers, referrals and replies. Check postings marks the ones that closed. Every ask, referral and status change is a line in the job's history. Filter by mode, size, job board, experience, and whether the employer is named.

## Claude beside every screen.

Ask about your search, or have it do the work.

<img src=".github/assets/readme-chat.png" alt="The chat beside a company page: asked why some jobs are undisclosed, Claude searches the tracker, opens the postings in Chrome and explains that a recruiting firm posted them for a client it does not name">

Cmd J opens a chat on any screen. It reads your tracker, changes statuses and notes, starts runs, redrafts an answer on an application you are reviewing, and works in Chrome in a tab of its own. Anything that sends waits on a card for you. Pick the model in Settings.

## You stay in charge.

- Applications go out without a review: starting an apply run, or turning on the daily routine, is your go-ahead. Stop a run, or discard one job in it, at any time.
- It never solves a CAPTCHA, never enters payment details or an ID, never types your own passwords, and never guesses an answer about you. A job that needs one of these is left for you.
- Claude writes to people in three ways only: your saved referral message, word for word; replies and follow-ups on LinkedIn, which go only when you press Send; and emails to people at funded startups, each one read and approved by you first.
- To find a code or link a careers site emailed you, Claude may see who wrote to you in those few minutes and how each email starts, with any codes hidden. Emails about payments, or from Google, LinkedIn and the like, are left out.
- Reading a conversation on LinkedIn marks it as read there. A chat that is not about a job is not kept.
- Sending from Gmail is off until you turn it on. Until then the app fills in each approved email and you press Send.

## Read this first: the risks

- **LinkedIn and most job boards don't allow automation** in their terms. Using Dream Job breaks them, and they can restrict or close accounts. Bulk connection requests are the most watched.
- **Everything goes out from your own accounts**, as you. Nobody reads an application before it goes, unless you do.
- **Cold email from your own Gmail** can land in spam, or get the account limited, when too much goes too fast. The app sends a few a day, a few minutes apart, and only what you approved.
- **Runs use your Claude plan**, or your API credits if you signed in with a key. A long hunt uses a lot.
- **No warranty** (Apache 2.0). Not affiliated with any job board, Google or Anthropic.

## Job boards

| Board             | What the hunt reads                                       | How applying goes                                                     |
| ----------------- | --------------------------------------------------------- | --------------------------------------------------------------------- |
| LinkedIn          | LinkedIn's job search, one role, mode and place at a time | Easy Apply, or the company's own site                                 |
| Wellfound         | The job search saved on your Wellfound account            | Its own form, with a note you see before it goes                      |
| Instahyre         | The jobs Instahyre recommends for your profile            | One step: it sends your Instahyre profile                             |
| JSGuruJobs        | JavaScript and TypeScript roles, by country and mode      | The company's own posting                                             |
| OnlyFrontendJobs  | Frontend roles, no account needed                         | The company's own posting                                             |
| Work at a Startup | The newest engineering roles at YC startups               | Its own form: a message to the founders, shown to you first           |
| Weekday           | The filters saved on your Weekday account                 | Weekday's Apply is handed to you; other jobs go to the company's site |

Referrals run on LinkedIn, whichever board the job came from.

## Your data

Everything stays on your computer, in `~/Library/Application Support/dream-job`: your tracker, settings, resume, chats, the passwords of accounts it made or reset on careers sites (locked with your keychain), and the app's Chrome profile, kept apart from your everyday Chrome.

## Troubleshooting

- **"Not signed in" during setup:** run `claude auth login`, then press **Check again**.
- **A site shows as signed out:** Settings, Accounts, then **Sign in**.
- **"Chrome is open for signing in":** use **Done signing in: connect** under Chrome in the top bar, or quit that Chrome window (Cmd+Q), and start the run again.
- **macOS won't open the app:** a `dist:mac:local` build only runs on the computer that built it.

## Feedback

Still in development. Ideas, issues and pull requests are welcome: [GitHub issues](https://github.com/INNOVATIVEGAMER/dream-job/issues)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) to run it from source, check it and build a release.

## License

[Apache 2.0](LICENSE). Every build includes `THIRD_PARTY_NOTICES.txt` for the open-source packages bundled into it.
