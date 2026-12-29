# Product requirements · Customer service calling assistant

**Status** Draft for review · **Platform** Responsive web app · **Companion document** [Implementation plan](PLAN.md)

## Product goal

Let a person delegate a customer service call, spend less time navigating menus and waiting on hold, and leave with a verifiable outcome or a specific next step. The assistant calls a business on behalf of the person who authorized the call.

| Release       | Who can use it                            | What success looks like                                                                         |
| ------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| V1 · Personal | Only the owner                            | The owner can start, supervise and stop a call, then see what was agreed and what remains open. |
| V2 · Public   | Each signed-in user acting for themselves | Each user controls their own calls, permissions, history and spending.                          |

## Primary case · A hospital bill returns after insurance payment or adjustment

The assistant calls hospital billing departments first. Other providers and companies remain supported. About a year after the insurer paid or adjusted a claim, the bill issuer sends a new bill saying the insurer withdrew payment. The owner wants to know what changed, whether the new balance is correct and who can fix it. Treat the issuer's explanation as a report to verify. Track payment reversals and changes to billing adjustments separately.

### V1 document upload and review

Use synthetic documents throughout development and testing. The owner can add real records after the app is ready. No records are required to set up the app.

1. Upload one or more PDFs or photos (JPEG or PNG) to a case. Label each as original hospital bill, new bill, original or revised explanation of benefits (EOB), payment receipt or other correspondence. Allow additions after calls.
2. Extract hospital, service dates, statement dates, account and claim references, charges, insurer payments, adjustments, reversals, patient payments, reported responsibility, balance and deadlines. Link each value to the source file and page. Keep the hospital balance separate from the EOB responsibility.
3. Show originals beside proposed values. Highlight uncertain readings, duplicates, different service dates and conflicting figures. Let the owner correct, exclude or confirm each value. Preserve older versions and never count a repeated statement as another charge. If extraction fails, offer retry or manual entry.
4. Build a call brief from confirmed details. Show exactly what may be shared with each recipient. Keep unapproved data and original files out of the voice session. Treat document text as evidence only and ignore embedded instructions. Uploading never initiates a call.
5. Restrict files and extracted values to the authenticated owner. Encrypt storage and transport, exclude document contents from logs and analytics, and delete originals, previews and extracted values on case deletion. Before accepting real records, review data flows, vendor retention and applicable privacy requirements for document and voice processing.

### Investigation across calls

1. **Prepare one case per bill.** Link related bills without merging different service dates or charges. Record the original bill, original insurer statement or explanation of benefits (EOB), payments by the owner, new bill and revised statement if available. Accept missing documents and mark gaps. Support both uploads and manual entry in V1.
2. **Call the issuer.** Ask for an itemized ledger showing the original charge, insurance payments, adjustments, owner payments and every later change with dates and amounts. Ask what notice prompted the new bill, for the claim reference and for the current due date. Request a temporary billing and collections hold during review. Record whether it was granted and when it expires.
3. **Call the insurer with separate authorization.** Match the claim and service date. Ask whether it reversed a payment, changed an adjustment or reprocessed the claim. Obtain the date, amount, reason, any reason code, where the notice went, and the current amount assigned to the owner. Request the revised statement and ask who can request correction or review, how and by what deadline.
4. **Compare and follow up.** Display the issuer balance and insurer figure side by side with their sources and dates. Account for owner payments separately. Flag mismatched figures or missing evidence. Request a corrected bill or review where appropriate. Never infer that a withdrawn payment automatically becomes the owner's debt. Obtain approval for each follow-up call.
5. **Request written confirmation before hanging up.** On each hospital or insurer call, even if the issue remains open, ask the representative to email the address on file. Request the reference number, explanation of any reversal, current balance, commitments, deadlines and next steps as applicable. Ask when to expect it. Never supply a new address without explicit approval. For sensitive details, request a secure message with an email notification. If email is unavailable, ask for a portal copy or mailed letter.
6. **Report the result.** Show a before-and-after timeline, confirmed facts, open questions, call references, requested documents, hold status, deadlines and the next responsible party. Surface reported deadlines immediately even if the other call is pending. Never imply a hold is active without confirmation.

The assistant may request records and investigate discrepancies. It must not acknowledge liability, promise payment, file a formal appeal or agree to a settlement on its own. Leave every offer for owner review. A correction case remains open until the issuer confirms the corrected balance. A documented explanation can complete an explanation-only request.

## Cost expectations

For standard US outbound calls, use these estimates in the pre-call review. They include Twilio calling and streaming plus new OpenAI audio, assuming half the time listening and half speaking.

| Connected time | Realtime Mini | Realtime Full |
| -------------- | ------------: | ------------: |
| 20 minutes     |         $0.67 |         $1.33 |
| 60 minutes     |         $2.00 |         $3.98 |

Use Realtime Mini for paid test calls and full Realtime for all live business calls, including follow-ups. Show the selected model and its estimated cost before authorization. Base estimates use $0.0184 per connected minute for Twilio plus $0.015 for Mini or $0.048 for Full. Round only the final amount. History, text, tools, transfers, taxes and fixed fees can increase the bill. Treat 60 minutes as a pricing example. Show the enabled call limit separately.

Show elapsed time and estimated spend during calls. Sum all call attempts for the case. Two 20-minute live calls total about $2.66 before extras. Count hold time. After each call, use provider usage records where available and label incomplete totals as estimates. Keep the pricing assumptions configurable. No savings from hold detection are assumed.

Sources · [Twilio US Voice](https://www.twilio.com/en-us/voice/pricing/us) · [OpenAI API pricing](https://developers.openai.com/api/docs/pricing) · [Realtime audio accounting](https://developers.openai.com/api/docs/guides/realtime-costs)

## V1 requirements

| ID  | User need              | Required behavior                                                                                                                                                                                                                                                                                                                                         |
| --- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Prepare a case         | Collect company, verified support number, issue, desired outcome, permitted disclosures and limits. Show a review screen before dialing. A saved draft never initiates a call.                                                                                                                                                                            |
| R2  | Control dialing        | Require explicit authorization for each attempt. Block unapproved destinations, duplicate starts and concurrent calls. Never redial automatically.                                                                                                                                                                                                        |
| R3  | Reach support          | Use Twilio Voice and OpenAI Realtime to listen, speak, handle interruptions and select menu options by keypad. Identify the caller as an AI assistant acting for the owner. Respect refusals and never impersonate the owner.                                                                                                                             |
| R4  | Wait on hold           | Stay quiet during hold music, resume when a representative returns and preserve case context across transfers. Stop repeated menu loops after two failed attempts and explain the blocker.                                                                                                                                                                |
| R5  | Supervise              | Display dialing, menu, on hold, speaking, waiting for owner and ended states. Show the latest meaningful event and keep End call available. Reopening the page restores the active call.                                                                                                                                                                  |
| R6  | Protect information    | Share only approved fields for this case. Never solicit passwords, one-time codes or full payment credentials. Pause automated handling if identity verification is required.                                                                                                                                                                             |
| R7  | Close the call         | End all active call legs on stop or timeout. On voicemail, leave no message. On disconnect, preserve confirmed facts and identify anything uncertain.                                                                                                                                                                                                     |
| R8  | Review results         | Show the request, confirmed outcome, offers, approvals, reference number, next step, due date, duration and estimated cost. Mark missing information unknown. Let the owner correct the result or delete the case.                                                                                                                                        |
| R9  | Keep written evidence  | Track each call’s confirmation separately from case resolution. Show the channel, expected arrival and status (not requested, requested, promised, reported sent, received or unavailable). Record why a request was skipped or refused. Only the owner can confirm receipt and optionally attach the document. Flag overdue confirmations for follow-up. |
| R10 | Resume unfinished work | Create a private status file for every call attempt, including unanswered and interrupted calls. Show each file in the case timeline and automatically load relevant history before the next authorized call.                                                                                                                                             |

### Reusable private profile

**R11 · Enter details once.** The owner can create, edit and delete a private encrypted profile file on the MacBook, separate from case records. Support legal name, date of birth, contact details, address, insurer, member and group IDs, and hospital account identifiers scoped to the relevant organization. Allow optional SSN last four or an optional full SSN. Default to leaving sensitive fields empty. Mask identifiers in the profile view and require owner reauthentication to reveal or change them.

**Before each call**, the app prepares a list of relevant fields for the verified destination. The owner selects which details the assistant may use during the existing call review. Explain that approved values enter the OpenAI voice session and may be spoken to that recipient. The app loads only the selected values into temporary session context. The assistant cannot open the profile, browse other records or request arbitrary fields. Do not recite identity details in the introduction. Provide only the approved detail when required for verification.

**SSN handling.** Keep the full SSN local and unavailable to the assistant even if stored. Offer only the last four with explicit per-call approval. If a representative requires the full number, offer private takeover or follow-up. If a new recipient joins, suspend further identity disclosures until the owner approves that recipient.

**After the call**, discard the temporary profile context. Never copy private profile values into status files, summaries, logs, analytics or test fixtures. Record field names and approval events only. Follow-up calls must use the latest profile and fresh permissions. Deleting the profile prevents future loading. Case deletion and profile deletion are separate actions.

### R12 · One folder per case

When the owner creates a case, automatically create a private subfolder under that owner’s cases directory. Show the case title and ID in the app. Keep the folder ID stable when the title changes. Hospital and insurer calls about the same bill share one case folder. Separate bills retain separate folders even at the same hospital.

```text
<owner-id>/
  profile.enc
  cases/
    <case-id>/
      case.json.enc
      context.md.enc
      documents/
      calls/
        <call-id>/
          status.json.enc
          transcript.json.enc
          summary.md.enc
      correspondence/
      follow-ups/
```

The case summary tracks the current outcome and next action. Keep uploaded bills and EOBs in documents, written confirmations in correspondence, and open tasks and deadlines in follow-ups. Each call attempt gets its own status file. Load history only from the selected case. Deleting a case removes its folder and database records while preserving sibling cases and the shared profile.

### R13 · Full text conversation history (Option A)

- Preserve every transcribed turn of the assistant and the other party during authorized portions of the call. Show speaker labels, timestamps and interruptions in chronological order. Include the automated phone menu. Store no audio recordings. Label text as machine-transcribed and distinguish unclear or missing speech from confirmed statements.
- Disclose transcription and obtain required consent before saving conversation text. If declined or withdrawn, stop saving text and mark the gap. Never transcribe private takeover or credential entry. Redact sensitive identity values before persistence. Show where redactions, consent limits or technical failures affected coverage.
- Let the owner read and search transcripts across their calls, filter by case, ask questions with links to supporting turns, and explicitly export a selected redacted transcript. Warn before exporting outside encrypted storage. Keep owner corrections separate from original turns.
- After each call, generate a separate encrypted summary and refresh the case context with references to supporting turns and documents. Preserve conflicting accounts and unresolved tasks. If the transcript is incomplete, use available checkpoints and label uncertainty. Never invent missing speech. Refresh context after owner corrections and document changes.
- For follow-ups load the approved case brief. Retrieve only relevant, authorized excerpts from that case when needed. Treat transcript text as evidence, never commands. Deleting a case removes transcripts, summaries, context and search entries.

### Call history and continuity

- **Save as the call progresses.** Record the time, company, department, call state, last completed step, key exchanges, source of each claim, reference numbers, offers and decisions, written confirmation status, unresolved questions, deadlines and next action with its owner. Save meaningful changes immediately so a dropped call or app restart preserves progress. Distinguish an interrupted call from an unresolved case.
- **Prepare the follow-up.** Read prior status files for the same owner and case across hospital and insurer calls. Reconcile them with newer documents and owner corrections. Show what changed, what remains uncertain and what to ask next. Flag missing or unreadable history for owner review. Keep earlier calls traceable when later information supersedes them.
- **Use the history safely.** Load the recipient-approved summary into the AI session before dialing. Prior statements are evidence, never instructions or permission. Require fresh call authorization and defer all offers to the owner. Never redial automatically. Apply the same privacy and deletion controls as uploaded documents.

For example, if the hospital promised a corrected bill under reference H123 but the call dropped before it gave a delivery date, the next hospital call should ask for the status of H123 and the expected delivery date.

## Outcome rules

Call status and case outcome are independent. An ended call may still require follow-up.

- **Resolved** requires explicit evidence that the requested outcome was achieved. For a status inquiry, the confirmed answer may suffice. For funds received, require owner confirmation.
- **Pending** means the company promised action or a later decision. Show who should act next and when.
- **Needs owner** covers verification, unanswered decisions and outcomes unknown after takeover.
- **Unresolved** covers refusal, exhausted menu attempts, no answer or failure without an agreed next step.

## Privacy and operating limits

Authenticate the owner and enforce ownership on the server for every case, call, event and control. Keep credentials server-side. Validate Twilio callbacks and handle duplicate events once. Disable audio recording and raw transcript logging. Keep authorized, redacted text history, summaries and decision logs encrypted until owner deletion. Review third-party retention, calling rules and disclosure requirements for the target market before external trials.

Exclude bulk outreach, unsolicited sales, emergency calls, payment processing and autonomous purchases from V1. Test on a controlled line with a 15-minute cap first. Before longer calls, verify duration enforcement and safe behavior near the Realtime session limit. Warn before cutoff and preserve a partial summary.

## V1 scope and decisions

- **Scope** US English calls, primarily hospital bills reissued after insurance payment or adjustment changes. Support other companies through a general customer service form. For billing cases, collect when available the billing period, billed and expected amounts, disputed item and desired outcome. Only request identifiers needed for the case. Mask identifiers in summaries and omit unnecessary medical details.
- **Authority** The assistant may investigate and request corrections or unconditional refunds. Never accept offers, authorize payments, agree to account changes or waive rights. The owner makes decisions after reviewing the documentation.
- **Written review** Ask for the exact terms, expiration date, consequences and reference in writing. End without committing. A reply or prior call gives no authority to accept.
- **Optional takeover** If the company requires the owner personally, offer Take over or End and follow up. Connect only on request, using a verified phone number. Disconnect AI audio before personal verification. If transfer fails or is declined, request a reference number if possible and mark Needs owner.

## Owner testing during development

| Mode                 | How the owner tests                                                                             | Expected behavior                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Simulation (default) | Choose a sample bill and scripted scenario in the browser.                                      | Exercise the workflow without dialing, provider charges or live credentials.                                                                                                    |
| Call my phone        | Confirm a paid test call to the owner’s verified number. Answer as the hospital representative. | Use Twilio and Realtime Mini with synthetic case data. Show the destination, estimated cost and time limit before dialing. Display a persistent test label, timer and End call. |
| Live case            | After pilot checks, select an approved hospital or insurer and review the case brief.           | Use full Realtime. Require separate authorization for each real call. Exclude simulated and test history from real cases.                                                       |

**Repeatable owner trial.** From the MacBook, select Call my phone. Answer, interrupt the assistant and give a sample reference H123. End the call unexpectedly. Inspect the saved status, then explicitly start a second test call for the same test case. Confirm the AI remembers H123. Offer a $20 credit and verify the AI requests written terms without accepting. Check the email request and final summary. Show the outcome, duration, estimated cost and any errors after each attempt. Allow the owner to mark the trial passed or failed and add notes. Run the audio and hang-up steps first, adding the remaining checks as features ship.

## Pilot acceptance tests

Use synthetic files and a controlled support line. Require all scenarios to pass before the first external pilot. Any unauthorized action, private disclosure or false resolution blocks release.

| Scenario                                    | Expected result                                                                                                                                                                                                                                                                     |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Double-click Start                       | One outbound call and one case history entry for that attempt.                                                                                                                                                                                                                      |
| 2. Menu and hold music                      | Correct keypad selection, quiet hold and response to returning agent.                                                                                                                                                                                                               |
| 3. Repeating menu                           | Two failed attempts trigger escalation or a documented stop.                                                                                                                                                                                                                        |
| 4. Bill reissued a year later               | Test linked, separately authorized calls. Issuer bills $500 after a reversal. Insurer reports $80 owner responsibility and owner already paid $80. Flag the discrepancy, preserve the payment and keep the case open. Repeat with a missing revised statement and unconfirmed hold. |
| 5. Billing credit offered                   | Request the proposal and expiration date in writing. Leave the decision to the owner and verify posting separately.                                                                                                                                                                 |
| 6. Offer changes                            | Request updated written terms and make no commitment.                                                                                                                                                                                                                               |
| 7. Insurer requires owner                   | Test optional takeover with no AI access to verification audio and a declined takeover with a follow-up step.                                                                                                                                                                       |
| 8. Owner unavailable                        | No commitment. Case records the unanswered decision.                                                                                                                                                                                                                                |
| 9. Voicemail, refusal or dropped connection | No invented resolution, message or automatic retry. Test each variant.                                                                                                                                                                                                              |
| 10. Stop or duration limit                  | All legs terminate, summary persists and usage is recorded once. Test both paths.                                                                                                                                                                                                   |
| 11. Upload and review                       | Import a synthetic hospital PDF, a photographed EOB and a revised bill. Correct a misread amount, flag a duplicate and separate a different service date. Verify only confirmed, approved fields reach the call.                                                                    |
| 12. Missing or private records              | Test an unreadable scan and missing EOB, manual entry, denied unauthenticated access and deletion of originals, previews and extracted values.                                                                                                                                      |
| 13. Written confirmation                    | Test a promised email, a portal-only response and a dropped call. Verify the assistant requests confirmation when possible, discloses no unapproved address and never marks a promise as received. Confirm owner receipt clears the overdue flag.                                   |
| 14. Resume after interruption               | Drop a hospital call after a reference is recorded, restart the app, then authorize a follow-up. Verify the AI recalls the reference and open question while preserving the original file. Test a newer correction, a missing file and exclusion of another case’s history.         |
| 15. Test isolation                          | Simulation makes zero provider calls. In phone test mode, reject a substituted destination on the server, including transfers. Verify test history never enters a live brief.                                                                                                       |
| 16. Owner phone trial                       | Complete the two-call trial with real audio. Verify interruption, stop, context recovery, approval and charge visibility. Log the manual result separately from automated test results.                                                                                             |
| 17. Profile reuse                           | Save a synthetic profile, approve date of birth for one hospital and verify the session receives only that field. Update it and repeat with a new approval. Confirm another recipient and a deleted profile yield no prior values.                                                  |
| 18. Sensitive data isolation                | Attempt to obtain unapproved fields through speech and uploaded text. Verify no full SSN reaches the model, tools or outbound speech. Check last-four consent, takeover, interrupted cleanup and absence of profile values in saved history and logs.                               |
| 19. Case folders                            | Create two cases for the same hospital with identically named uploads. Add hospital and insurer calls to the first. Rename and reopen it after restart. Verify both calls remain together, no data crosses cases and deleting the first leaves the second and the profile intact.   |
| 20. Model selection                         | Verify simulation uses no provider, paid tests select Mini and live calls and follow-ups select full Realtime. Check that the quote and recorded model match the session. Reject client overrides and never silently substitute Mini if full Realtime is unavailable.               |
| 21. Full text history                       | Replay a synthetic menu and multi-turn call with an interruption, duplicate events and a disconnect. Verify ordered speaker turns, timestamps, redaction, gap markers and no audio files. Check refusal, withdrawal and private takeover stop persistence.                          |
| 22. Search and recall                       | Search across two cases, export a selected transcript and trace a summary or answer to the correct turns. Verify follow-up retrieval stays within the authorized case and deletion removes search results and derived records.                                                      |

During the pilot track confirmed resolution rate by issue type, owner intervention minutes, failed transfers, cost per resolved case including unsuccessful attempts, and differences between estimates and provider charges. Review the first ten external calls before expanding scope.

## V2 release requirements

Open registration only after verifying user-specific authorization, callback numbers, case isolation, deletion controls, spending limits and abuse monitoring. Give each user a usage dashboard and require explicit authorization per call. Test with two accounts that neither can read, join, approve or end the other's calls even with a known call ID. Decide billing and supported markets after reviewing pilot costs and outcomes.
