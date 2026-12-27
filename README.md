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
- A room holds up to 90 players, one per animal.

## Pausing and coming back

- The host has a Pause button during the game. A pause hides the question and stops the clock; on Resume the question comes
  back after a 3-second countdown, with the time that was left.
- If the host, or more than half of the players, are offline for 10 seconds during a timed step, the quiz pauses itself.
  No time limit runs out while they are away.
- To come back, open the same link, type the code, or tap "Go back to room" on the home page. On another phone or browser,
  "Already in this quiz?" gives players their place and points back.
- The host never changes by itself. The host can pass the role on with "Make someone else host". If the host has been away
  for a minute, the others get a button to take over.

## What happens to rooms

- Every quiz gets a random four-letter code that no existing room is using.
- An unfinished quiz is kept for 30 days after the last visit, any other room for 2 days. Then the questions, names and
  scores are erased, and the code can be drawn again for a new, empty room.
- "New quiz, same players" removes the old questions and scores from the room straight away.

## What is in here

- `src/engine.js`: the rules and scoring
- `src/worker.js`: the Cloudflare part, one Durable Object per room
- `public/`: the page the phones load (`i18n.js` has every English and Italian text)

Third-party parts: Fluent Emoji by Microsoft (MIT), Preact and htm (MIT, Apache-2.0), SheetJS Community Edition (Apache-2.0),
qrcode-generator (MIT), the fonts Fredoka and Rubik (SIL Open Font License).
