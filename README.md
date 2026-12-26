# Quiz me up

A live quiz for friends. One person loads an Excel or CSV file, everyone answers on their own phone.
Nobody needs a Claude account, and players need no account at all. Cloudflare's free plan is enough.

## Put it online

You need a free Cloudflare account. Pick one of the two ways.

### In the browser (nothing to install)

1. On github.com, create a new repository (private is fine). On its page choose "uploading an existing file",
   drag in everything inside this folder, including the `src` and `public` folders, and commit.
2. In the Cloudflare dashboard, open Workers & Pages, choose Create application, then GitHub, and pick the repository.
3. Keep the project name `quiz-me-up` (it has to match `wrangler.jsonc`) and choose Save and Deploy.

### From a terminal (Node.js 22.19 or later)

Inside this folder:

    npx wrangler login
    npx wrangler deploy

Either way the game is then at `https://quiz-me-up.YOUR-SUBDOMAIN.workers.dev`.

## The quiz file

.xlsx, .xls, .ods or .csv, with these columns in this order. A header row is optional.

| Number | Question | Answer A | Answer B | Answer C | Answer D | Correct letter |
|---|---|---|---|---|---|---|

Questions run in the order of the first column, up to 300 per quiz. C and D can be empty. Commas, semicolons and tabs all work in CSV files.
`public/sample-quiz-en.xlsx` and `public/sample-quiz-it.xlsx` are ready-made examples.

## The rules

- A right answer is worth 10 points.
- Speed points (the host can turn them off) rank the right answers by time. The quickest 25% get 5 more, the rest of the
  quickest 50% get 2 more. In numbers: 5 if fewer than 25% of the right answers came before yours, 2 if fewer than 50% did.
  So the quickest right answer always gets 5, and equal times get equal points.
- Times are measured by the room, from the moment the question opens to the moment the answer arrives.
- A question closes when time is up or when everyone taking part has answered. The host then moves the game on.
- In "Play or sit out" mode, everyone has 20 seconds before each 5 questions. No choice means sitting out. If nobody plays,
  those questions are skipped. The final score is the average over the questions a player took part in; an unanswered one counts as 0.
- Right answers are sent to phones only after a question closes, the host's included.
- If the host is gone for 30 seconds during a game, another player gets the host's buttons.
- A room holds up to 50 players, one per animal, and is erased after 6 hours without anyone in it.

## What is in here

- `src/engine.js`: the rules and scoring
- `src/worker.js`: the Cloudflare part, one Durable Object per room
- `public/`: the page the phones load (`i18n.js` has every English and Italian text)

Third-party parts: Fluent Emoji by Microsoft (MIT), Preact and htm (MIT, Apache-2.0), SheetJS Community Edition (Apache-2.0),
qrcode-generator (MIT), the fonts Fredoka and Rubik (SIL Open Font License).
