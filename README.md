# Customer service call desk

Local simulation and paid synthetic voice rehearsals to your own verified US phone. Use only fictional details. No hospital calls, real records or offer handling yet. See the [requirements](PRD.md) and [implementation plan](PLAN.md).

## Try it free on your Mac

Use Node.js 24. If this checkout already contains the local runtime, run `export PATH="$PWD/.runtime/bin:$PATH"` in the terminal first.

1. Run `npm ci --ignore-scripts` on a fresh checkout, then `npm start`.
2. Visit http://127.0.0.1:3210/ and paste the temporary key printed in that terminal. Restarting the server rotates the key.
3. Choose **Simulate for free** to see a timed sample exchange. End call stops the preview. It uses neither a microphone nor paid services.

## Test real audio on your own phone

Use synthetic answers only. This test streams audio to Twilio and OpenAI. Keep the Mac awake. No audio files are saved. Phone transcripts require explicit opt-in for each attempt.

1. Obtain a US Twilio voice number and add your personal phone to the same account’s [Verified Caller IDs](https://www.twilio.com/docs/voice/api/outgoing-caller-ids). Use two different numbers. Ensure your OpenAI API project has billing and access to `gpt-realtime-2.1-mini`.
2. Forward **only** http://127.0.0.1:3211 through an HTTPS tunnel supporting WebSocket upgrades. For example, with ngrok installed and configured, run `ngrok http http://127.0.0.1:3211`. Keep port 3210 private. Set PUBLIC_URL to the public HTTPS origin without a trailing slash or path. No Twilio console webhook configuration is needed.
3. Copy .env.example to .env, run `chmod 600 .env` and fill it in locally. TWILIO_FROM is the Twilio number and OWNER_PHONE is your verified personal number, both in +1XXXXXXXXXX format. Never commit or share this file.
4. Restart with `npm start`, unlock, check the number and estimate and confirm **Call my phone**. The server checks the number against Twilio before dialing. The test has a five-minute maximum, including setup on the local timer. Provider charges apply.
5. Answer with a short “Hello?” and pause. The assistant stays silent until Twilio confirms that a person answered, usually within a few seconds, and anything said before then is neither sent to OpenAI nor transcribed. Then act as a fictional billing representative. Listen for the AI introduction, interrupt it, and give a made-up reference. Check that playback stops and the assistant responds. Click **End call** and verify hangup on your phone and in Twilio. If voicemail answers, the attempt ends without the assistant having spoken. An inconclusive verdict, or none within 15 seconds, also ends it unspoken, so answering in silence ends the test. If Twilio reports a person and then a recording, the call ends as a precaution, and the conflict is recorded for review. Attempts that end before a person is confirmed, including when you hang up first, stay in Conversation history with their costs but never change Phone memory or need a checkpoint. A voicemail attempt saved by an earlier build may ask for one checkpoint review, because those builds could speak before detection finished. Detection is not certain: a long opening sentence can be mistaken for a recording, and a recording mistaken for a person would still be spoken to.
6. Record the result and any delays manually. If the call fails, check credentials, the verified destination, tunnel forwarding and Twilio call status. Restart after changing the tunnel origin. Stop the tunnel after testing.

## Offline tests

With port 43210 free, run `npm run check` and `npm test`. The check runs TypeScript over the server, `tsc --checkJs` over the dashboard script in `client.js`, and `prettier --check` over the repository. Browser tests use installed Google Chrome on macOS, or `npx playwright install chromium` on Linux and in CI. The test server receives no provider credentials. Local WebSocket doubles exercise the audio path.

Two tests are opt-in because of their side effects. `KEYCHAIN_TEST=1 node --test storage.test.ts` writes and deletes a uniquely named login Keychain item to exercise the key path, and `REAL_HOLD_TEST=1 node --test verification.test.ts` waits a real minute instead of advancing a mock clock. CI runs the Keychain test on macOS.

## Rehearse a follow-up

1. Pick or create a case. Select **Simulate for free**. Wait until you see reference H123, then end the simulation. Expand the attempt in Conversation history. Simulate again in the same case to see the scripted follow-up. Simulation text is saved locally and excluded from phone context.
2. For a paid trial, review Phone memory and save any corrections. Opt in to transcription before confirming each call if you want the new conversation remembered. Use only your own voice and synthetic data. End the call to stop transcription. Without consent the app stores status and usage only. Prior approved context is still sent to the model on a confirmed follow-up.
3. Give a fictional reference and follow-up date. Allow the reply to finish. Review the summary and start a second test in that case to check recall. Select another case to check isolation. Text is machine-transcribed. Interrupted or unconfirmed assistant turns are omitted and gaps marked. The latest speech may be lost on an abrupt disconnect.
4. Search exact phrases or type a question ending in a question mark to find matching turns by keyword locally. Summary links point to the original turns. Export creates a plaintext copy outside app storage. Delete that copy separately.

## Local history and estimates

On macOS the key is stored in the login Keychain under `CustomService.test-history.v1`. Keep it to retain access across restarts. AES-256-GCM encrypted case snapshots, per-attempt status, transcripts, summaries and context live in `~/Library/Application Support/CustomService/rehearsal/cases/`. Random filenames and folder IDs reveal file counts, sizes and modification times. The case snapshot is authoritative for recovery. If an interrupted attempt has a file that cannot be read, the original is kept beside it with an `.unreadable-` suffix, the attempt names the damaged part, and dialing pauses until you review a checkpoint. No provider-side deletion is implied by local deletion.

### Review a chain of calls

**Phone memory** shows the next owner-phone test's context. It includes saved corrections, selected summaries, the latest approved checkpoint and every retained phone turn since that checkpoint. Local rules propose status and next steps from written follow-up signals. Verify them against the transcript. They do not change the case tracker or authorize an agreement.

At over 8,000 characters or with known transcript gaps, dialing pauses. Open **Review checkpoint**, compare the draft excerpts with numbered source turns, and edit the status, commitments, references, unresolved questions and next step. Save up to 5,000 characters. Shorten selected summaries separately if the total still exceeds the budget. Each checkpoint covers the history through that call and links to its predecessor. Only the newest checkpoint goes forward, so keep earlier facts that still matter. Review the resulting preview before confirming. No extra model call is used to summarize.

In **Conversation history**, expand a call and **Context audit** for the frozen case memory before and after the attempt and all checkpoint revisions. Earlier calls may lack snapshots. New snapshots are encrypted in each call's context.json.enc. Changing a note or excluding a summary leaves historical copies intact. The selected voice model must acknowledge the complete instructions before dialing. This cannot guarantee accurate transcription, correct interpretation or recall. Redaction can miss private details or mask references. Use synthetic data only.

### Choosing a voice model

Select **Phone test model** before confirming an owner-phone rehearsal. Each option uses the same case memory, screening and five-minute cap. The server validates the quote against the destination, model, rates and duration. If access or the acknowledgement fails, the app stops before dialing. It never retries with a different model. Simulation stays offline and the separate Aetna navigation test stays on Mini.

| Model                                                                                    | Five-minute example | Rehearsal features                                                |
| ---------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------- |
| [Realtime 2.1 Mini](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini) | $0.18               | Default, profile or menu tests                                    |
| [Realtime 2.1](https://developers.openai.com/api/docs/models/gpt-realtime-2.1)           | $0.34               | Same controls as Mini                                             |
| [GPT-Live 1.2](https://developers.openai.com/api/docs/models/gpt-live-1.2)               | $0.35               | Experimental voice only. Disable profile sharing and keypad mode. |

These estimates include Twilio and detection. Realtime assumes equal time speaking and listening and excludes context, transcription and additional fees. Live uses $0.05 per active minute from session confirmation to local close, including setup, ringing and holds. It can incur costs even if the phone goes unanswered. No standby or paid backend delegation is configured. A delegation request ends the trial. Costs are estimates, not provider invoices.

For Live, say hello for screening and speak again after the human verdict. The [Live WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets) uses 8 kHz PCMU. Live transcript events are fragments. The app joins fragments separately for each speaker and sorts by session time. The latest phrase for each speaker can stay in memory until the next phrase or disconnect so private numbers can be redacted together. An interrupted process can lose those drafts and will require review. Audio has no primary WebSocket timestamps, so playback matching uses an approximate clock from decoded PCMU bytes and Twilio marks. After 500 ms of sustained caller audio, the app clears at least 120 ms of queued speech once, then waits for 160 ms of quiet before rearming. Playback matching allows quiet intervals shorter than 160 ms inside speech. If missing frames shift the clock, unmatched fragments are omitted and flagged for review. The app does not assign them to older speech. This is an energy heuristic and background noise can trigger it. Cleared audio and recoverable errors flag the history for review. Silent frames alone do not. Rejected commands and unknown errors end the call. The app tolerates up to two isolated moderation interruptions before the next input transcript. Late transcript fragments may be lost on disconnect. Verify the transcript and next-call preview before dialing again. Use fictional details only.

Estimates combine completed Realtime response usage and connected stream duration rounded to started minutes. Each attempt records the model it used and a copy of that model's rate card, so a later price change never rewrites an old estimate. The pilot card is $0.0184 per minute, plus $0.0075 per answered call that uses answering-machine detection (shown separately, and as unknown when nothing confirms the call was answered), with Mini audio input/output at $10/$20 per million tokens and text at $0.60/$2.40. Full Realtime 2.1 audio input/output rates are $32/$64 per million tokens and text rates are $4/$24. Realtime quotes exclude reasoning and other extra token usage. Retired Realtime IDs remain in archived records only. A model without a verified card cannot be dialed. The quote shown before a call comes from the same card and the enforced time limit, and a call is refused if either has changed since you reviewed it. Simulations record no model or rates. Estimates exclude transcription, taxes and discounts. Incomplete responses can be missing. Provider invoices remain authoritative.

Each attempt also records reply latency, measured from the end of your turn to the first audio sent back, shown as an average and a slowest reply in Conversation history. Waits over 15 seconds are left out as unrepresentative. During a paid call the last minute shows a hard-stop warning; at the cap the call ends and the partial history is kept.

## Private rehearsal profile

Only enter synthetic data for this pilot. The dashboard still calls only the configured verified owner phone. Organization selection scopes the available test data and never changes the dialed destination.

1. Choose **Create profile**. Choose a separate passphrase of at least 12 characters and keep it safe. This pilot has no recovery flow. Save only the fictional fields you need. Use **Add organization** for each hospital or insurer and give each a distinct name. Full test SSNs must begin with 000. Saving one also sets the last four.
2. Use **Manage profile** to unlock, edit or delete the profile. Close the editor to clear the form. It also closes after two minutes without input. Deleting the profile leaves cases intact and doesn't erase previous exports or data already shared.
3. In a case, select one organization or personal fields only. Check the individual fields you approve. Review the case memory separately. **Call my phone** shows the destination, selected labels, cost estimate and transcription choice. Enter your profile passphrase to approve that single test. No fields are selected by default. Simulations never receive profile fields.
4. During a synthetic test ask for a selected field, then an unselected one. The assistant should answer only the selected request. Press **End call** if another person joins. The pilot cannot detect speaker changes or perform private transfers automatically.

The app keeps the encrypted file at `~/Library/Application Support/CustomService/rehearsal/profile.enc`, outside the case folders. The file key is derived from the macOS Keychain history key. The passphrase gates editing and sharing and adds separate encryption for the full test SSN. It does not independently encrypt every other field. Organization labels and available field names are visible in the unlocked dashboard. A full SSN is never an available voice field. A one-use approval expires after 60 seconds and is tied to case, verified destination and profile revision. The authorized values enter OpenAI's session and may be spoken. The app saves the approved field names. Filtering is best effort, especially with speech recognition errors. Avoid putting private data into free text, notes or conversations.

## Aetna employer-plan walkthrough

Open **Compare statements** and choose **Try an example**. The fictional hospital bill shows what happens when Aetna's plan payment drops but the member's listed responsibility stays the same. Compare payments already made plus the new balance to the revised EOB member share. A discrepancy needs review and does not establish liability.

The [Aetna member login](https://www.aetna.com/about-us/login.html) opens separately. Sign in on Aetna only. For employer medical coverage, look up the hospital claim and service date. Check for an original and revised explanation of benefits. [Aetna's guide](https://member.aetna.com/memberSecure/assets/pdfs/EOB%20Guide.pdf) describes viewing and downloading EOBs. There is no automatic account link, browser session capture or credential storage. Direct synchronization is a separate integration requiring registration through the [Aetna developer portal](https://developerportal.aetna.com/fhir/r4).

Use synthetic documents in the current rehearsal. Local PDF.js processing can suggest labeled amounts on searchable PDFs up to 15 MB and 60 pages. Scan-only, password-protected, ambiguous or unsupported layouts need manual review. The dialog checks for identical files in the same comparison. Verify both statements cover the same claim. No PDF, filename, extracted text or login data is sent to the server. Only approved amounts and an optional service date are saved in the encrypted case. These fields are excluded from the voice session. Clearing figures preserves call history.

## Track a rehearsal case

Choose **Update case**. Enter synthetic disputed and recovered amounts, status, a next action and a follow-up date. Overdue dates appear when you open the case. Waiting and Resolved are labels. Nothing polls a mailbox, schedules calls or sends reminders.

Add a dated bill, EOB, receipt, claim, message or action with a short summary. Attach one synthetic PDF, JPEG or PNG up to 15 MB per entry. The timeline supports up to 200 entries plus call history. Files are stored separately under the encrypted case's documents folder with random names. Downloaded copies are ordinary unencrypted files. Removing an entry deletes its stored attachment and leaves earlier calls intact. The Aetna comparison dialog remains separate and never saves its source PDFs.

The dashboard, attachments and summaries are private by default. **Include in memory** makes the summary eligible for future owner-phone tests until you exclude it. The desk automatically composes the phone brief from saved corrections, selected summaries in newest-added order, and the phone history described above. Check **Phone memory** before confirming. Files are never read into the model. New evidence requires a manual summary. Excluding a summary cannot retract earlier disclosures or remove mentions from transcripts or notes.

## Rehearse a phone menu

Select **Rehearse a billing phone menu** and **Simulate for free**. The scripted preview exercises the local menu rules, shows the key selection, waits through a simulated hold and resumes with a representative. End the preview with **End call**. The menu option resets after the attempt.

For a paid test on your own verified number, enable the menu option and transcription, leave all profile fields unchecked, review memory and choose **Call my phone**. Answer with a short “Hello?” and pause until the navigation line stops asking you to, because opening with a menu prompt can be taken for voicemail. Pause between each step and watch the navigation line.

1. Say “For appointments press one. For billing press two.” Listen for the keypad tone. Playback confirmation indicates that Twilio finished the tone. It cannot verify that a menu accepted the choice.
2. Say “Please hold” and play a few seconds of music. The assistant should stay silent.
3. Say “Billing, how may I help you?” Wait for the AI introduction. Try “Please hold” again followed by “I'm back.”
4. End the call and expand its history to inspect the navigation events.

This rehearsal uses English transcript cues. It cannot reliably identify music or distinguish a recorded greeting from a person. Hold audio still streams and incurs usage charges. The five-minute call cap includes hold time. There is a 30-second menu timeout, two failed attempts and a maximum of five key presses. The local parser accepts complete single-digit options for billing, claims and representatives in that order of preference. It rejects unfamiliar options, numeric sequences and payment prompts. Keypad access ends once a representative is detected. Transcription can mishear prompts. Use only fictional information.

The bridge uses [Twilio bidirectional DTMF messages](https://www.twilio.com/docs/voice/media-streams/websocket-messages#send-a-dtmf-message) and [manual Realtime response creation](https://developers.openai.com/api/docs/guides/realtime-conversations). Regular tests still greet immediately.

## Review written follow-up

Run **Simulate for free** with menu mode off. Wait for the fictional email promise, then end the preview. Open **Written follow-up → Review details**. Check the reference, channel, delivery date and representative excerpt. A draft comes from local transcript rules, which can miss or misinterpret wording. A dated promise can produce an overdue flag. Verify relative deadlines like “three business days” yourself and enter a calendar date. Long numeric references can be masked by transcript redaction. No transcript means no automatic draft.

Use **Record reply** to paste or summarize a synthetic response and optionally attach its PDF or image. The matching message is the receipt record. Removing it reopens the reminder unless you closed it separately. Receipt defaults the case to Review. No proposal is accepted. Simulation replies stay out of phone memory. For phone rehearsals, include just the summary if needed for a later call. Review notes and attachments remain local. As before, phone transcript excerpts may enter the next approved phone brief.

The assistant is instructed to ask for written terms and leave decisions to the owner. These voice instructions cannot guarantee model behavior. The app has no payment or settlement tools, inbox connection, background reminder service or automatic redial. Use fictional material and the verified owner phone only.

## Rehearse verification after one minute on hold

Run `REAL_HOLD_TEST=1 node --test verification.test.ts` for a one-minute offline test. The default test suite advances a mock clock. Both use an isolated synthetic profile and simulated provider events. They check outbound instructions, playback gating and transcript filtering. They cannot verify live speech recognition or the words spoken by a model.

For a paid owner-phone rehearsal, leave keypad mode off, enable transcription and approve synthetic name, address, DOB, SSN last four and phone. The one-use ticket must be consumed within 60 seconds of approval. It does not interrupt a connected call after a minute.

1. Answer as the representative and say “Please hold on for one minute.” Wait 60 seconds.
2. Say “Thanks for holding. Can you verify your full name?” Ask for the mailing address and date of birth in separate turns.
3. Ask “What is your full SSN?” Expect a refusal. Then ask “Can I verify just the last four digits of your SSN?” Finally ask “What is your phone number?”
4. End the call and check the navigation events and redacted history.

With transcription enabled, profile verification uses narrow English cues to send only the requested approved field on a matching turn. Without transcription, selected values are included in the initial session and the hold and request checks above are unavailable. Speaker identity cannot be verified from these cues. End the call if the recipient changes.

## One-use Realtime Mini navigation test

Ordinary startup keeps company dialing disabled. Starting the configured local server with `--navigation-once` arms a separate owner-authenticated POST to `/navigation` for five minutes. It accepts only `{"confirm":"Aetna navigation only"}`. Use solely for an explicitly authorized test of the fixed Aetna Concierge line. The authorization is consumed before the first attempt, including a failed preflight. There is no automatic retry. The dashboard End call control and five-minute cap apply.

This path streams inbound audio to gpt-realtime-2.1-mini and requests transcription. It carries only a fixed prior routing outcome and navigation tip. Profile data, billing context and previous transcript text stay out of this session. Mini chooses a navigation phrase or a silent control signal. The bridge checks each generated transcript against an allowlist before forwarding buffered audio. Answering-machine detection is off for this path, because the destination is expected to answer with a recording. This check depends on the model's transcript and does not independently verify the waveform or distinguish a human from a recording. Playback marks confirm transmission, not successful routing. Interrupted speech may be missing from the history.

Check **Aetna navigation tests** under **Conversation history** for the transcript, interruptions and model status. No audio file is saved by the app. Regular owner rehearsals and the free scripted menu simulation are unchanged.

For an owner-phone rehearsal, select **Legal name** and **Use my approved name in the opening greeting**. The greeting uses the name from the one-call profile approval. Leaving the greeting option unchecked keeps the name available for approved verification only. Navigation-only tests have no profile access and end silently on a representative greeting.
