# Submission checklist — Cognizant Open Agentic Web Challenge

Deadline: **2027-01-11 08:00 PT**. The project in this folder is complete
and locally verified. Everything below is the parent-side remainder:
hosting, media, and the Devpost form. (Registration and submission were
deliberately NOT done by the builder.)

## 1. Host the site (GitHub Pages, ~10 minutes, phone-friendly)

- [ ] Create a public GitHub repo (e.g. `careloop`) and upload the
      contents of this folder, **excluding** `DEVPOST.md`,
      `VIDEO_SCRIPT.md`, `SUBMISSION_CHECKLIST.md` if you prefer them
      private (harmless if included — but the tests/ folder references
      the partner; keep `tests/` out of the published site to avoid
      confusing crawlers: it is not linked from the site).
      Simplest: upload everything except those three docs and `tests/`.
- [ ] Settings → Pages → Deploy from branch → `main` / root. Wait for the
      green “Your site is live” banner.
- [ ] Open the live URL and run the smoke test:
      - [ ] Page loads, dashboard cards are populated.
      - [ ] Click “Is ibuprofen safe with her medicines?” → consent card
            appears → Allow once → answer shows both checks (this also
            proves the live cross-site call to RxGuard Commons works
            from the real origin).
      - [ ] Click “Request a metformin refill” → dialog → confirm →
            medicines table updates.
      - [ ] Click “Book a blood test next week” → pick first slot →
            confirm → appointment appears.
      - [ ] Open `…/agent-manifest.json` and `…/careloop.network.json`
            directly — both return JSON.
- [ ] Note the exact live URL for the Devpost form.

## 2. Screenshots for the Devpost gallery (capture from the live site)

- [ ] Hero + dashboard (full width, shows it is a complete product).
- [ ] The consent card during the ibuprofen question (the
      interoperability + privacy story in one image).
- [ ] The refill confirmation dialog (the safety story).
- [ ] The safety answer showing both CareLoop's check and the RxGuard
      Commons independent check.
- [ ] The booked appointment + “Agents working for you” panel open
      (observability).

## 3. Demo video (< 2 minutes)

- [ ] Follow `VIDEO_SCRIPT.md` shot-for-shot (narration is TTS-ready;
      no AI-narration ban in the rules; the video must show the project
      running in a browser).
- [ ] Upload (YouTube/Vimeo, public or unlisted per Devpost's field) and
      keep the link for the form.

## 4. Devpost submission form

- [ ] Register/sign in on Devpost and join the “Open Agentic Web
      Challenge” hackathon (cognizant-agenticweb.devpost.com).
- [ ] Project name / tagline / description: paste from `DEVPOST.md`.
- [ ] Project URL: the live GitHub Pages URL from step 1.
- [ ] Video link from step 3; screenshots from step 2.
- [ ] Built-with list: from `DEVPOST.md`.
- [ ] Submit **before 2027-01-11 08:00 PT**; keep the confirmation.

## 5. If you win (post-award only — do nothing now)

- [ ] Identity verification + tax form (W-8BEN) will be requested by the
      sponsor/administrator (Cognizant) after judging — this was the
      disclosed plan: enter first, verify only if a prize is won.
- [ ] Prizes: $5,000 / $3,000 / $2,000, three places only.

## Known caveats to be aware of (not blockers)

- The runtime in `runtime/` is an **original implementation** of MVP
  Profile 0.3 written from the spec text (the reference runtime was not
  copied or executed, per the security review during the build). If you
  want maximum spec fidelity, the official reference runtime from
  github.com/cognizant-ai-labs/agentic-web could be swapped in — the
  site's artifacts (manifest, network, actions, bridge) are written to
  the same contracts — but test the full flow again after any swap.
- `agent-mcp.json` declares `available: false` (honest for a static
  bundle); the network does not depend on MCP.
- The partner call depends on RxGuard Commons staying live at
  ihnpop.github.io; if it is down during judging, the safety flow still
  completes on CareLoop's own check and says so in the answer.
