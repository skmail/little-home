# Rules for agent workers (read this instead of a long brief)

- Work in the main checkout and commit each visible step as soon as it works; reloads of the live game are fine. Use a git worktree only when another agent edits the same file at the same time; then land on main the moment the change works.
- Commit only your own paths with an explicit pathspec: `git commit -m "…" -- <your paths>`. A bare `git commit` also takes whatever other agents staged in this shared checkout. Never commit anything from `scratch/claude-bridge/` and never quote in-game message text anywhere (commits, docs, comments). Do not push: the main session pushes after it checks.
- Visible first: land the change the user asked for, then stop and report. No extra proofs, soaks or look rounds unless the brief asks. Polish only where the user points.
- One slice per worker. Before stopping, write the state the next worker needs into the feature's plan doc (`docs/<feature>.md`, a short "State" section): files, atlas ids, what is done, what is weak, next slices.
- Read narrowly: `grep` first, then only the lines you need. Probes: `scratch/lib/probe.mjs` (launch with `devUrl` against a dev server where possible, step, setCamera, shot, strip, assertClean) and `?solo=<section>` (src/solo.ts).
- Shots: crop to what is being judged; one small sheet per round.
- At most 2 heavy jobs (vite build, headless browser) at once on the laptop. Never wait with `until ! pgrep -f <name>`: the loop's own command line matches, so it never ends; wait on a PID (`while kill -0 $pid; do sleep 2; done`). Leave no background loops behind when you stop.
- Ship code: nothing without a caller, comments say why, `npx tsc --noEmit -p .` clean, zero deprecated APIs.
- Taste (the user's rules): matte, textured, soft edges, joints meet, no bloom/glow halos, nothing clips to white but lights, calm ambient motion (period >= 3 s), no shimmer. Look values go through the look system (CLAUDE.md, `docs/plan.md`).
- Commit messages end with the session's attribution lines given in the brief.
- Report: commit hashes, shot paths (absolute), weak points. Short.
