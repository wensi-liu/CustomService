# Customer service calling assistant

## Proposed pilot

Only the owner can initiate calls. Start with US English insurance billing inquiries and disputes. Keep a general option for other companies. Prioritize hospital bills reissued after an apparent insurance reversal. Follow the [PRD investigation workflow](PRD.md) across separately authorized calls to the bill issuer and insurer. Identify the assistant as AI acting on the owner's behalf. Share only approved details. Use synthetic billing records for testing.

## Test-driven development

For every behavior in every milestone, including bug fixes, write a failing test first. Run it and confirm it fails for the intended reason. Implement the smallest change that passes, then refactor and rerun the suite. Each implementation PR should link the acceptance scenario, describe the initial failure and report automated results and any manual trials separately.

- Start with a test harness and a failing test that an unauthorized request cannot dial. Test the permitted path with fake providers before connecting live credentials.
- Use a controllable clock, synthetic documents, simulated Twilio callbacks and scripted Realtime events. Test decisions, timing, duplicate events and recovery deterministically. Verify observable actions and stored facts instead of exact AI wording.
- Test the browser through the backend and temporary storage. Run the offline suite with `npm test` locally and in CI on every PR. Block outbound network calls to providers and omit live credentials in CI. Require a passing suite before merging.
- Deliver **Call my phone** with the first working voice milestone. Before enabling it, implement owner authentication, signature checks, server-side destination enforcement, explicit cost confirmation, a time limit and End call. Use synthetic data and separate test storage. Keep external destinations disabled. Include setup and repeatable manual test steps with each working milestone.

## Voice model selection

Write failing tests for scenario 20 using fake provider sessions. Resolve the model and pricing together on the server from the authorized mode. Simulation stays offline. Paid test calls use Realtime Mini. Live business calls use full Realtime. Bind the selection to the reviewed quote, verify it at session creation and record it in the call status. If the configured model is unavailable, stop the attempt, close any open call leg and show the error without switching models.

## Private profile implementation

Implement before live case intake. Start with failing tests for scenarios 17 and 18. Use an owner-scoped encrypted file outside the repository and web root. Keep its encryption key in macOS Keychain. Use authenticated encryption, atomic updates and masked views. Fail closed on a locked keychain, missing approval or invalid file. Keep the optional full SSN separately encrypted and inaccessible to the voice-session builder. Save last four separately for approved use.

The backend builds an allowlisted, short-lived snapshot bound to owner, call and recipient. No profile file access or lookup tool is exposed to the model. Invalidate the snapshot on disconnect, transfer, recipient change or revocation. End the model session if a disclosed field must be removed. Filter persisted output and errors for sensitive values, including spoken digit variants. Use synthetic profiles in both test modes. Verify isolation with fake provider payloads and storage assertions.

## Case storage

Start with a failing isolation test for scenario 19. Create the [case directory layout](PRD.md#r12--one-folder-per-case) before the first upload or call. Use server-generated opaque IDs for owners, cases, calls and files. Keep titles and original filenames in encrypted metadata. Resolve paths from authenticated ownership and reject traversal and symlinks. Store encrypted files outside the repository and web root, with separate test and live roots. Recover incomplete creation or deletion on restart without recreating deleted cases.

The encrypted case record, not SQLite, is the source of truth for the pilot. See [ADR 1](docs/adr/0001-encrypted-json-case-storage.md) for why and for the conditions that should reopen the decision. Written confirmations and open follow-ups live inside the case record rather than in separate `correspondence/` and `follow-ups/` folders.

## Implementation order

1. **Prove the call path.** Use a controlled test number. A Node.js and TypeScript server starts a [Twilio call](https://www.twilio.com/docs/voice/api/call-resource), returns TwiML with Connect/Stream, and bridges the secure WebSocket to [OpenAI Realtime](https://developers.openai.com/api/docs/guides/realtime-websocket). Match G.711 μ-law audio on both sides. On interruption clear queued Twilio audio and truncate unplayed model speech. Verify two-way speech, interruption and cleanup after either party hangs up.
2. **Navigate a test phone tree.** Implement a restricted press_key tool using [Twilio DTMF messages](https://www.twilio.com/docs/voice/media-streams/websocket-messages). Allow menu selection only. Test repeated prompts, silence, hold music and a returning agent. Stop after two failed menu attempts. Cap pilot calls at 15 minutes, including hold time. [Realtime sessions](https://developers.openai.com/api/docs/guides/realtime-conversations) last up to 60 minutes. Owner rehearsals currently run a 5-minute cap, warned in the dashboard for the last minute. Verify duration enforcement and the partial summary at that cap before raising it.
3. **Build document intake.** Use synthetic hospital bills, EOBs and receipts. Validate PDF, JPEG and PNG files, store privately with encryption, extract text with OCR fallback for scans and retain page references. Implement the [document review workflow](PRD.md#v1-document-upload-and-review), including manual correction, duplicate detection, recipient-specific disclosure and deletion. Test with synthetic records until privacy and provider reviews are complete.
4. **Build the user controls.** Capture destination, goal, allowed details and optional verified callback number. Show call state, elapsed time and End call. Request written terms for owner review. Never accept offers, authorize payment or change the account. If the company requires the owner personally, offer optional takeover via Twilio Dial with AI audio disconnected. On refusal or failed transfer, save a follow-up step and mark Needs owner.
5. **Save outcomes.** Link multiple calls to each bill case in its encrypted case record. Store party, source, date, claim reference, payment and adjustment history, owner payments, reported balances, hold confirmation, deadlines and next step. Add a pre-hangup email request for each representative call. Save the confirmation channel, expected arrival, status and any refusal or missed request per call. Support manual receipt confirmation, attachment and overdue flags without inbox access. Show discrepancies and total cost across attempts. Separate call completion from issue resolution. Require explicit confirmation of the requested outcome before marking resolved. After takeover ask the user for the result.
6. **Persist and reload call history.** Create an encrypted JSON status file per attempt at `cases/<case-id>/calls/<call-id>/status.json.enc` under the owner directory before dialing. Write the attempt's own files on each live checkpoint and the case record at creation, connection and exit, including failures, always by atomic replacement. Rebuild an attempt left in progress from its own files on startup and flag it interrupted. Before follow-up, read the case files, merge newer evidence and corrections, and preview a concise recipient-specific brief for approval. Include unresolved items even from older calls. Pass only the approved brief to Realtime. Treat saved text as untrusted data. Delete files and checkpoints with the case.
7. **Build full text history.** Start with failing scenarios 21 and 22. Gate persistence on consent and call state. Reconcile incoming and outgoing transcript events by turn ID and playback position. Exclude unplayed assistant output and flag uncertain cutoffs. Redact before writing encrypted checkpoints, deduplicate retries and recover partial transcripts on restart. Never store audio or raw event payloads. Generate a separate summary and case context with stable source links after each attempt. Make regeneration retryable without redialing. Test owner-scoped search, export, cited answers, recipient-filtered recall and deletion.
8. **Gate real calls.** Authenticate the user, validate Twilio signatures, keep credentials server-side, restrict destinations and enforce duration and spending limits. Disable audio recording and raw transcript logging. Review provider retention, destination policies and applicable calling and disclosure requirements for the chosen jurisdiction. Test duplicate callbacks, disconnects, voicemail, refusal to speak with AI and attempts to elicit private data. No automatic redial.

## Deferred before the first external pilot

These are known gaps against the requirements above, not oversights. Each
needs its own milestone with manual verification on a real call.

- **Optional owner takeover.** The assistant can decline verification and ask
  for owner follow-up, but there is no Twilio Dial transfer and no Needs owner
  handoff. Scenario 7 cannot pass yet.
- **Document OCR.** Searchable PDFs are parsed locally with PDF.js. Scans need
  an OCR dependency and a correction flow before scenario 11 or 12 can pass.
- **Full Realtime for live calls.** Only Mini has a verified rate card, and
  `ratesFor` refuses to dial an unpriced model. Adding full Realtime means
  adding its confirmed published rates with the model.
- **Menu failure and cost metrics.** Reply latency and per-attempt cost are
  recorded. Menu failure counts are not aggregated yet.

## Pilot acceptance

Run all 22 PRD scenarios using synthetic documents and the test line. Require correct outcome classification, no unauthorized disclosures or commitments, and successful stop or takeover on every applicable test. Include a year-late rebill with conflicting balances and a prior owner payment. Verify that the second call requires authorization and neither a reversal nor a requested hold is treated as proof of liability or protection from collection. Log latency, cost and menu failures. Review failures before dialing a real company.

## Version 2 — calls on behalf of each app user

Design version 1 with an owner ID on every case and call. In version 2 replace the single-owner sign-in restriction with individual accounts. Verify each user's takeover number and require explicit per-call authorization. Scope all data access, live events, controls and usage limits to the authenticated owner. Add deletion controls, abuse monitoring and per-user budgets. Before opening registration, test that a second account cannot read, join or end another user's call, even with its call ID.
