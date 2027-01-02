# Beris Work OS: design notes

The brief is `docs/briefs/work-os-brief.md` (stages A to J). This file is the working design: what is
reused, the rules every stage keeps, and what each stage adds. It is updated at the end of each stage.
The short Persian summary for a new chat is in `docs/CLAUDE_MEMORY.md`.

## 1. What was already there, and how it is used

| Need in the brief | Already in Beris | Decision |
|---|---|---|
| Spaces (team, branch, project) | `work_pods`: a named group with a list of member ids, pinned notes, handoff items; tasks already point at a pod | A pod **is** the work group. It gains a kind, a purpose, a link to a warehouse/office/unit, closing, and members in rows with a place each. No second table of groups. |
| Tasks | `work_tasks` with statuses, history, a per-person view filter | Reused. Comments, people who follow a task, steps, accept/decline and reminders are added to it (stage D). |
| Handover between roles | `pod_handoff_items` with its own states | Reused for work passed between people; shift handover is new (stage E). |
| Notifications | `work_notifications` with read state per person | Reused; snooze, quiet hours and preview privacy are added (stage F). |
| Who may do what | `resolveEffectiveAuthContext` (role, policy, positions, time-bound delegations), `workspaceScopeService` (which records a person sees) | The only sources of rights. Nothing in Work OS grants access to a record. |
| Structure | `org_departments`, `org_positions`, `position_assignments`, `permission_delegations`, `offices`, `warehouses` | Reused as what a group can be tied to. |
| Fresh data without refresh | `/api/workspace/pulse` (one mark per business, polled) | Reused as the pattern; chat gets a mark per person so a message does not reload every screen of the business (stage C/F). |
| Assistant | conversations and memories per person, a fake model server for tests | Reused; retrieval goes through the same access functions as the screens (stage H). |
| Files | none (two images kept as text in rows) | New in stage C: one store, checked at every download. |
| Live bar ("island") | one event at a time, set by the client; reminders kept on the device only | Fed from the server in stage G; reminders move to the server in stage D. |

## 2. The four kinds of data

Defined in code, in `server/services/dataClasses.ts`, with a test that fails when a table has no kind.

- **Private personal**: one person's own (assistant conversations and memories today; notes and reminders
  in stage D). Only that person reads it. No role reaches it. A backup holds only the maker's own rows.
- **Shared team**: a work group, its people, and later what is said and shared in it. Read by the people
  of the group.
- **Business operational**: invoices, customers, stock, tasks, approvals. Read by role and scope.
- **Immutable audit**: what happened, as it happened. Added to, never changed.

(`system` is the app's own bookkeeping: sign-ins and retry answers. Never in a backup.)

## 3. Rules every stage keeps

1. **Being in a group is not a permission.** A member, a manager, a follower or a person in a conversation
   gets no invoice, customer, price or stock figure from that. A record shown inside a conversation, a
   task, a notification or an assistant answer is checked against the reader's own rights when it is read.
2. **Whoever runs the business arranges groups but does not read them silently.** They may rename, close
   and change who is in any group. To read what is said, they join like anyone else; joining is written
   in the audit log and (from stage C) said in the group.
3. **Private means private.** Personal notes and reminders are read by their owner only. A manager, an
   administrator and a backup made by someone else do not get them.
4. **Unknown is refused.** A person whose account is off, a group of another business, a name that is not a
   working colleague: all get "not found" or "refused", and an outsider is not told that a group exists.
5. **Chat is not the audit log.** Messages can be edited and removed (with their earlier text kept for the
   people of the conversation); audit and accounting events are never touched by chat.
6. **The assistant has the asker's rights and no more.** It never posts money or stock by itself.

## 4. Stage A (done): groups and the access core

- Migration `063_work_spaces`: `work_pods` + `kind`, `purpose`, `linked_type/id`, `created_by_user_id`,
  `archived_at_iso`; new `work_space_members (space_id, business_id, user_id, role, added/removed…)`.
  Groups made before get their people from the old id list (only those who are of the business).
- `server/services/spaceService.ts` is the one place that answers "what may this person do in this group"
  (`spaceAccess`: `mayRead`, `mayPost`, `mayManage`) and the one place that changes who is in a group.
  The old id list on the group's row is kept in step for the older screens (managers and members).
- Kinds: `team`, `department`, `branch`, `warehouse` are the standing groups and are made by whoever runs
  the business; `project` and `temporary` can be made by anyone who works there. Places: `manager`,
  `member`, `follower` (reads only). A group keeps a manager; only whoever runs the business may leave it
  without one. A closed group stays readable, takes nothing new, and its people are frozen.
- `/api/spaces` (list, make, rename, put a person in or change their place, take out or leave, close,
  open). The older `POST /api/os/pods` goes through the same service.

## 4b. Stage B (done): groups on screen

- Migration `064_work_space_origin` (`work_pods.origin_key`). A kind decides what a group may be tied to
  (`warehouse` → a warehouse, `branch` → an office, `department` → a department; the others to nothing).
- `GET /api/spaces/setup` gives, in one answer, what the new-group sheet needs: working colleagues (name
  and job only), the kinds this person may make, the places with "already has a group", and suggestions.
- Suggestions come from the real structure and only for whoever runs the business: everyone, one team per
  job held by two or more people, one group per warehouse that has a keeper. One that was made, or made and
  later closed, is not offered again (`origin_key`; for a warehouse, any group ever tied to it). They are
  passive: nothing is made until a person presses.
- Screen `src/components/spaces/GroupsDesk.tsx` (rules in `src/lib/groupDesk.ts`), on the work centre's
  groups tab above the handoff board: list (mine first), search past five groups, closed groups behind a
  disclosure, the chosen group's card beside the list (a sheet on a phone), people with job and place,
  add / change place / take out for managers, join for whoever runs the business, leave, rename, close,
  open again; "new group" sheet with kind, place, people, purpose. Suggestions are on the page only while
  there is no group yet; afterwards they wait at the top of the new-group sheet and fill it in one press.
- A closed group now refuses new handoffs, notes and scanned documents on the older doors too (409).

- One word, «گروه» («گروه کاری» where it could be taken for a customer or product group), on every
  screen, server message, search result and assistant line; `src/lib/__tests__/group_words.test.ts` keeps
  the older words out. The assistant still understands the old word when somebody types it.
- The handoff board under the groups page is the chosen group's board ("تحویل‌های کار «name»"): it follows
  the group opened above, shows the group's notes (they were stored before, and no screen showed them),
  and is read only for a closed group (work under way can be finished) and for a follower. The workspace
  snapshot carries `closed` and `followerUserIds` per group; a follower gets the board, and stops getting
  it when taken out. The board no longer makes groups.

Left: a few home figures still use the old words because their text is pinned by the golden file of
`buildHomeDataBundle` (needs the owner's word to regenerate it).

Known and kept for now: the handoff board is operational work, so whoever runs the business sees every
group's handoffs and pinned notes in the workspace snapshot, as before. Conversations (stage C) follow
`mayRead` and are not put in the snapshot.

On a phone the groups page is reached through the work centre's tab strip; it gets its own place in the
phone's navigation when there is something to read there (stage C).

## 4c. Stage C (done): conversations

C-1, the service (done):
- Migration `065_conversations`: `conversations`, `conversation_messages` (running number per conversation,
  reply, mentions, a key made by the sender's device), `conversation_message_revisions` (earlier texts),
  `conversation_reads` (how far each person has read). All four are `shared_team`.
- A group's conversation has the id `cv_<group id>`; its row is made with the first thing written, so
  groups made earlier, or seeded, need no data migration.
- `server/services/conversationService.ts` never decides who may read or write: it asks the group
  (`spaceAccessFor`) at every call. Whoever runs the business gets "join first" (403); everybody else who
  is not of the group gets "not found", also for a single message's id.
- The group's own events (joined, added, left, removed, closed, reopened) are written into its
  conversation by `spaceService` through `conversationLog.ts`, inside the same transaction.
- Edit and take-back are the writer's only. An edit keeps the earlier text for the group's people. A
  take-back blanks the message row and gives its text to nobody; the text is kept in the revisions table,
  which no route reads (how long it is kept is the owner's decision).
- "New" for a person: other people's messages after the last one they saw, and how many of those name
  them. Reading marks only move forward. A newcomer reads the history with nothing marked new.

C-2, the routes (done):
- `/api/conversations` (list with what is new), `/:id/messages` (page, post), `/:id/read`,
  `/messages/:messageId` (change, take back), `/messages/:messageId/revisions`.
- A message is not a change of the business's records, so it does not move the business's mark and
  nobody's workspace is loaded again for it. Each conversation has its own count
  (`conversationMark.ts`); a person's mark is made from the counts of the conversations they read at
  that moment, and the existing pulse request carries it as `talk`. No new polling request.
- One person may write 40 messages a minute; the count is the person's, not the office's address.

C-3, the screen (done):
- A group opens on its conversation; its people are a second tab. Somebody who only arranges a
  group (not a member) gets no tab and no request for the conversation is made.
- `GroupConversation.tsx` shows what the server answered and follows `mayPost`; it decides nothing
  about access. Its pure parts (day and hour in Tehran, wording of group events, merging pages,
  the first new message, names in the text) are in `src/lib/conversationView.ts`.
- One key per message made on the device: sending the same message again after a failure makes no
  second message; a changed text gets a new key.
- "Read" is told to the server only while the window is visible.
- The count of new messages stands beside each group in the list and goes once the conversation is
  open and read. The page learns that something was said from `talk` in the pulse.

- The same count is on every page: the app reads `GET /api/conversations` when `talk` moves and hands
  the sum to the shell. The side menu counts it beside the groups item and, with the approvals, on the
  work centre. On a phone it is counted on the tab that leads to the groups; a role whose bar had no
  such tab gets a fifth one once the person is in a group.
- A message that arrives below a reader who has gone up to older ones is not read: a button at the
  foot of the log counts them and leads down; reading is told to the server when the reader is there.

Left of C-3: the handoff board still stands under the groups page; stages D and E decide its place.

C-4 (a), the file store (done; `server/services/conversationFiles.ts`, migration 066):
- A file travels in pieces of 256 KB (25 MB a file, ten files a message). The screen asks which
  pieces arrived and sends the rest; the same start asked twice is one file.
- Bytes are kept in the database beside the file's row (`collab_file_chunks`). No name chosen by a
  sender is ever a path. The name is kept for showing only, cleaned of folders and unseen characters.
- What a file is, is read by the server from its first bytes and must agree with the ending of its
  name. Accepted: pictures, recordings, films, PDF, Word, Excel, PowerPoint, plain text and csv.
  Programs, pages, svg, packed folders and anything unknown are refused, and a file whose bytes
  disagree with its name is thrown away at once. There is no virus scan; an old Word or Excel file can
  carry macros. This is said to the owner, not hidden.
- A file belongs to one message of its own sender: fully arrived, the author's, in this conversation,
  not sent before. A message with a file may have no text.
- Handing out is asked at every request (`openFile`): same business, file complete, tied to a message
  that was not taken back, and the asker reads the group now. Anybody else gets "not found": whoever
  runs the business without being a member, a colleague outside, another business, an account turned
  off, a person taken out a moment ago.
- A file leaves as something to keep: attachment, `nosniff`, `no-store`, and a policy that lets it run
  nothing. The screen fetches it with the sign-in and shows it from the browser's memory.
- Limits: 30 starts a minute a person, 20 unsent files a person, unfinished files older than a day
  are swept, 2 GB a business (`BERIS_FILES_QUOTA_MB`).
- All doors are under `/api/conversations`, so a travelling file moves nobody's screen; the message
  that carries it moves `talk` for the group's people only.
- The bytes are **not** in a full backup (names, sizes and messages are); the backup screen says so,
  and a file whose bytes are not in an installation answers 410. Whether a backup should hold them is
  the owner's decision.
- Access is asked in one place for messages and files: `server/services/conversationAccess.ts`.

C-4 (b), files on the conversation screen (done; `src/lib/fileUpload.ts`,
`src/components/spaces/useOutgoingFiles.ts`, `OutgoingFiles.tsx`, `MessageFiles.tsx`):
- A file starts travelling when it is picked, pasted or dropped, one after another. Its row shows only
  what the server holds; nothing is estimated.
- A message waits for its files: while one travels or has failed, neither the button nor Enter sends.
- A dropped line is tried three times a piece, then offered again by hand, and goes on with the same
  file from the piece it stopped at. A refusal by the server is shown in the server's words and is
  not offered again.
- An empty file, one over 25 MB and the eleventh file are refused on the spot.
- Taking a file off the row calls it off and has the server forget it; so does leaving the
  conversation with unsent files.
- In a message: pictures are shown (fetched when they come into view) and open larger; a recording
  plays in place, fetched on the first press; papers and films are handed over when pressed.
- Every file is fetched with the sign-in and kept in the browser's memory only while its conversation
  is open under that sign-in (`FileUrls`); the page never holds a direct address of a file.
Left of C-4 (b): no film playing in place, no PDF preview, no smaller copies of pictures.

C-4 (c), voice messages (done; `src/components/spaces/useVoiceRecorder.ts`):
- A recording is made in the browser and stays there until the person sends it; it is handed to no
  speech service, and nothing turns it into text.
- Sending a recording is one press: it ends, travels through the file store as a recording with its
  measured length, and the message goes once it has arrived, with the words already written.
- After anything went wrong (the line dropped, the server refused, the message was not taken), nothing
  goes by itself any more: the recording waits in the row for the person.
- A recording ends by itself at ten minutes and then waits for the person; one too short to hold
  anything is not sent; leaving the conversation lets go of the microphone and keeps nothing.
- Why the microphone did not open is said in the person's words, never in the browser's.
Left of C-4 (c): turning a recording into text, a picture of the sound, pausing while recording.

C-5 (a), direct conversations on the server (done; `server/services/directConversations.ts`,
migration `067_direct_conversations`):
- A direct conversation (`dm_<uuid>`) has no group. Its readers are the people listed for it
  (`conversation_members`) and nobody else: running the business, managing somebody, or holding any
  role gives no way in. Everybody else gets the same "not found" as for an id that does not exist.
- The same set of people has one conversation, whoever asks and in whatever order (`member_key`,
  unique per business). Up to twelve people with the asker; more than that is a group.
- It starts only with working colleagues of the same business; "not of this business" and "account is
  off" get one answer. A person whose account is turned off loses it at once and is shown to the
  others as not working.
- Every door of a group conversation serves it too (read, write, reply, naming one of its own working
  people, editing with the earlier text kept, taking back, read marks, files, pictures, recordings),
  because access is decided in one place from the id (`knownConversation`).
- The person's mark moves for its people only. `POST /api/conversations/direct {userIds}` gives the
  conversation they have or a new one, and is slowed to twenty a minute a person.
- A backup holds a direct conversation (row, people, messages, earlier texts, read marks, file rows)
  only when whoever makes the backup is one of its people.
- Its rows are team data shared by exactly its people: the tables are `shared_team`, and the rule
  above narrows them.
Left of C-5 (a): no leaving and no adding (another set of people is another conversation), no name
for a conversation of several people.

C-5 (b), direct conversations on screen (done; `src/components/spaces/DirectTalks.tsx`):
- They are listed under the groups, each named by the other people; starting one is a sheet with the
  working colleagues, and asking for the same people again opens the conversation they already have.
- The conversation itself is the group conversation screen with other words, so every ability
  (replies, naming, files, pictures, recordings) is the same and is built once.
- Found on the way and fixed: on a phone a short message was folded into two lines, because a bubble's
  width limit was a share of a row no wider than the bubble. The row is now as wide as the conversation.
Left of C-5 (b): no shortcut from a colleague's card or a group's member list; with many groups the
part sits far down the page.

C-5 (c-1), the conversation of a record, on the server (done; `server/services/recordConversations.ts`):
- A customer or supplier, an invoice, a product and a task each have one conversation. Its id is made
  of the record (`rc_<kind>_<record id>`), so nothing has to be created before somebody writes.
- Read and write = may see the record, asked at every call (`seenRecord`), with the rules the
  workspace and the task list already use. A test on the real server holds the two together: for
  seven roles, whatever the workspace shows has a conversation and whatever it hides has none.
- Being told is narrower than being allowed. The writer, whoever is named, and the people the record
  belongs to (while they may see it) are listed in `conversation_members`; only they get the
  conversation in their list and their mark. Everybody else finds it on the record.
- Somebody who comes to a conversation later starts at the message that brought them.
- One door was added, `GET /api/conversations/record/:type/:recordId`; everything else is the
  ordinary conversation doors.
Left of C-5 (c-1): no way to stop following; the list looks at a person's sixty latest record
conversations; the conversation of a deleted record stays stored and unreachable.

C-5 (c-2), the conversation of a record, on screen (done; `src/components/spaces/RecordTalks.tsx`):
- One button, "گفت‌وگو", in six places: the card and the page of a customer or supplier, the page of a
  product, the invoice sheet beside the list, the invoice panel and the task panel. It carries the
  count of what is new on that record, fed from one list the app already holds (`TalkContext`), so a
  button asks the server nothing until it is pressed.
- On a page the conversation opens in a sheet drawn at the end of the page (a portal): opened from a
  card that sticks while the list scrolls, the sheet stayed under the bar at the top. Inside the
  frosted side panels it opens in place under the button, because such a panel confines a fixed sheet.
- The screen is the group conversation with the words handed in (`words`), and one line above it says
  who reads: every colleague who may see the record. "Not for you" and "not there" are the same
  sentence, with no box to write in and nothing to retry.
- The groups page lists these conversations as a third part, found by the same search.
Left of C-5 (c-2): no button on the goods card beside the list; with many groups the part sits far
down the page; a seller has no goods page in the menu and reaches a product's conversation only from
the groups page.

C-6 (a), reactions, pins and bookmarks on the server (done; `server/services/messageMarks.ts`,
migration `068_message_marks`):
- A reaction is one of a short fixed list. It and a pin are the conversation's own (shared team data):
  made by whoever may write there, seen by every reader, and in a backup exactly where the
  conversation's messages are. A conversation holds up to `PINS_MAX` pins.
- A bookmark is private personal data: a table with a `user_id`, read through a door that answers
  only for the caller, never joined into what another person is given, moving nobody's mark, and in
  no backup but its maker's. Listing asks again whether the person still reads each conversation.
- A message its writer takes back loses all three. None of them is made on a taken-back message or
  on what the group itself said.
- One door per mark, each idempotent (`PUT … {on}`), behind one per-person rate limit.

C-6 (b-1), the same on the conversation screen (done; `src/components/spaces/MessageMarks.tsx`):
- Reactions sit under the message as small chips; pressing one joins it or takes one's own back. The
  six offered open from the message's own row of buttons. Somebody who only reads sees the chips as
  text and has one button on a message: the bookmark, which says it is for them alone.
- Pins stand above the conversation in one line and open into a list; the list is asked from its own
  door with every load, so a pin made by somebody else arrives with the next change.
- One component draws all three kinds of conversation, so groups, colleagues and records got this at once.

C-6 (b-2), the list of one's own bookmarks (done; `src/components/spaces/MyBookmarks.tsx`, `src/lib/bookmarkView.ts`):
- A button beside "new group" opens a sheet that asks the server each time it opens. The server
  answers only for the asker and only with conversations they still read, so the screen decides nothing.
- Each kept message names its place (group, colleagues, or the record), who said it and when, and can
  be opened or let go. A conversation the page's own list does not hold is lent to the list only
  while it is open; after that the server's list decides again.
- Letting a bookmark go from the list has the open conversation read itself again, so the small sign
  on the message leaves too.

C-6 (c-1), search on the server (done; `searchConversations`, `readableConversations`,
`src/lib/messageSearch.ts`, `server/services/messageSearchText.ts`, migration `069_message_search_text`,
`GET /api/conversations/search?q=&in=&before=&limit=`):
- Permission comes before text. The set of conversations the asker reads *now* is built first, by the
  same answers that open a conversation (groups they are in, their own direct conversations, and the
  conversation of every record they may see, told of it or not), and only those are looked in. There is
  no "match, then filter": nothing about an unreadable conversation can be told, not even by a count
  or by how long the answer takes. The set is rebuilt at every search, so leaving a group or losing a
  customer ends finding at once. With `in=` the one conversation is asked for exactly as when it is opened.
- Each message stores a key beside its text (`search_text`): its words and the names of its files,
  one way of writing each letter and digit, no spaces or half-spaces. The query is brought to the same
  form and compared with `instr`, so nothing in it is a pattern. The key is written when a message is
  posted or changed and emptied when it is taken back; a recording's machine-given file name is left
  out; the program's own notes in a group have none. If `searchKey` ever changes what it gives, a new
  migration must key the stored messages again (a test pins a sample).
- No new table, so no new kind of data: the key travels with its message in a backup under the
  message's own rule, and an older backup is keyed by the migration when it is restored.
- Newest first, 20 at a time (50 at most), continued from `next` (moment and id of the last hit).
  A hit is the message exactly as the conversation gives it to this reader, with its place. Searching
  marks nothing as read. 30 searches a minute per person.
- Measured with 100,000 messages in 40 groups: about 75 ms for a search over all of them, about 2 ms
  inside one conversation. The readable conversations are scanned; a text index is the step after
  this if a business ever holds millions of messages.

C-6 (c-2), search on the screen (done; `TalkSearchSheet` in `src/components/spaces/TalkSearch.tsx`,
`foundIn` in `src/lib/messageSearch.ts`):

- A button beside "my bookmarks" on the groups page opens a sheet that says it looks only in the
  conversations the reader reads. Nothing is asked under two letters of the search key; the server is
  asked once the typing rests (300 ms); a search that was typed over is dropped and its late answer is
  never shown. A shut sheet asks nothing; opened again it keeps the words and asks anew, because the
  reader's access may have changed.
- Each hit shows its place with its kind, who said it and when, and a piece of the text with the
  found words marked as they were written, however they were typed. When the words stand only in a
  file's name, that name is shown. If the exact place cannot be found safely, nothing is marked.
- On a wide screen the search can be narrowed to the conversation open beside the lists (`in=`); on a
  phone it cannot, since nothing is open behind the sheet. Opening a hit shuts the sheet and opens
  its conversation, also one that is not in the page's lists.

C-6 (c-3), going to one message (done; all in `src/components/spaces/GroupConversation.tsx`, wired
in `GroupsDesk.tsx` and `RecordTalks.tsx`; the server is unchanged):

- Search, "my bookmarks" and the list of pins take the reader to the message itself. A message that
  is on screen is only scrolled to. Otherwise the part of the conversation around it is brought with
  two requests (25 messages up to it, 25 after it), and the message is centred, ringed and focused. A
  conversation that is only now opened opens on that part straight away.
- While such an older part is in front of the reader and does not reach the newest message, nothing
  is marked as read, what is said meanwhile is counted and not joined to the part, and the part is
  paged both ways ("earlier" above, "later" below). The sticky button at the bottom brings the newest
  page, opened where the unread begins. Sending from an older part shows the newest page with the
  sent message at its end.
- On the groups page a wish reaches only the conversation it was made for, each wish carries a new
  number, and a conversation opened by hand afterwards opens at its newest messages.

C-6 (d-1), moving a message to the conversation it belongs in, on the server (done; migration
`070_moved_messages`, `moveMessageTx` and `movePlaces` in `conversationService.ts`):

- The message row itself moves to the end of the destination: its id stays, so its files, its
  search key, its earlier texts and personal bookmarks go with it. It stands there at the moment it
  was brought; when it was written, and every place it has been (`moved_json.steps`), is kept.
- A line written by the program stays in the old place under the same number and moment (an
  `event` of type `moved`), and carries the sender's key of the message, so a message sent again
  from a weak connection gets the line back and is not written twice. Reactions and the pin were
  the old place's and are dropped; the answer-to number is cleared; only readers of the destination
  stay named.
- Who: the writer, or whoever arranges the group the message was written in; only the writer in a
  direct or record conversation. The mover must be able to write in the source. Whether they may
  move is asked before anything about the destination, so a refusal tells nothing about it.
- Where: a conversation the mover reads and writes in. The writer must read it too (409 otherwise),
  unless their account is off: nobody's words go where they cannot follow them.
- What each reader is told is asked at read time. The name of the place a message came from
  (`moved.from`) and of the place it went to (`event.movedTo`, with its number there) are given
  only to somebody who reads that place now; `null` otherwise. An earlier text is given only to
  somebody who reads the conversation it was said in (`conversation_message_revisions.conversation_id`,
  empty meaning "where the message is"); the "changed" flag follows the same rule. A backup tests an
  earlier text against the conversation it was said in, not the one the message is in now.
- Doors: `POST /api/conversations/messages/:messageId/move { toConversationId }` (20 a minute per
  person) and `GET /api/conversations/messages/:messageId/move-places`.

C-6 (d-2), the same on screen (done; `MoveMessage.tsx`, `GroupConversation.tsx`, `GroupsDesk.tsx`):

- The action stands among a message's buttons for its writer, and on everybody's messages for
  whoever arranges the group (`mayMoveOthers`, from `space.my.mayManage`). The sheet asks the
  server where this message may go (`move-places`) each time it opens, shows each place with what
  kind of place it is, narrows a long list by name, and moves nothing until a place is picked and
  the button pressed. A refusal is shown in the server's words and the sheet stays open.
- After a move the screen asks the server for the one row that now stands at the message's number
  and puts it there; the line is never made up on the screen.
- The line says who moved whose message and where to, and leads to the message when the server
  named the place for this reader (`event.movedTo`) and the page has a way out (`onGoElsewhere`).
  It keeps the message's number and can be focused, so an old answer or bookmark still arrives.
- A brought message says where from, who brought it when that was not its writer, and when it was
  written; "the place before" leads back to the line (`moved.from.seq`, added for this).
- On the groups page one function opens any place the server named on one of its messages
  (`openPlace`), for search results, bookmarks and moved messages alike.

Stage C is complete with this. Left for later, none of it in the way of stage D: turning voice into
text (an owner decision), a separate view of one thread of answers, "seen by" for each message,
and telling the writer that a message was reacted to or moved (stage F).

## 4d. Stage D (in progress): tasks, assignment and reminders

Already there and reused: `work_tasks` with states, a history, a per-person view filter and notices.
Gaps found by reading and running it: no rule for who may be handed a task, no way for the receiver to
say no or hand it back, no way back for a task, and nothing to stop two people overwriting each other.

Six pieces: D-1 the rules of giving a task (done), D-2 people on a task and its steps (done), D-3 the task
screen in the desk style, D-4 private reminders and notes on the server, D-5 reminders and the agenda
on "my desk" and in the island, D-6 repeating tasks and the overdue notice to the giver.

### D-1 (done): the rules of giving a task

Migration `071_task_giver`: `given_by_id`, `given_by_name` (who put the task on its present holder)
and `earlier_givers_json` (the givers before that, oldest first). An older row reads its maker as
its giver.

- **Who a task may be handed to** (`server/services/taskGiving.ts`, the only place that says so):
  oneself; anybody, for whoever runs the business (`system.org.manage`); the people holding a live
  position in a live department one heads; and people one shares an open group with, both as manager
  or member (a follower neither gives nor is given through the group). An account that is off is
  nobody's colleague. Being tied to somebody is about the organisation only: it opens no record.
- **The receiver must be able to open the task.** The filter that decides what a person sees is run
  for the receiver before the task is written (`assertReceiverSees`): at creation, at a hand-over and
  when an edit changes the words. A refusal says so in plain words.
- **The group a task is put in** must be one the maker writes in or arranges; a closed group takes no
  new task; a group the maker cannot see answers "not found".
- **What a task is about.** For a customer or supplier, an invoice or goods, the maker must see the
  record (`seenRecord`, the same check as record conversations) and its name is never taken from the
  caller. At every read the name comes from the record as that reader sees it now; a reader who
  cannot see the record gets the task without the link, the id or the name, and a flag
  (`relatedHidden`) so the screen can say so. The list, the inbox, search, the desk and what the
  assistant is told all read through the same function.
- **Answering.** A task put on somebody else lands `open` and reads "waiting to be taken". Only its
  holder answers: take it, say no (`declined`, with a reason) or, once taken, hand it back
  (`returned`, with a reason). Nobody declines their own task. The task goes back along its givers to
  the nearest one who still works here and can still open it, and that person's own giver is
  restored, so a task handed on twice can go back twice. With nobody left it becomes `open` with no
  holder, for whoever may take it.
- **Who may do what** (`canActOnTask`): the holder works the task; the maker and whoever oversees
  (owner, accountant, payroll for payroll tasks) cancel it, change its words and hand it on; the holder
  may hand it on too, within their own ties. A task with no holder can be taken by anybody who sees
  it, and taking it makes them the holder. The inbox offers each person the moves this function
  allows them, nothing else.
- **Two people at once.** Every change moves `updated_at_iso` forward. A caller that says which state
  it saw (`expectedUpdatedAtIso`) is refused with 409 and the other person's name when the task moved
  meanwhile; changing the words always requires it.
- **An account turned off** hands its unfinished tasks back the same way (`handBackTasksOf`, called
  from `upsertUserPolicyTx`), with the reason in the history and a notice to whoever receives them.
- **Notices** go only to people who can open the task at that moment, never to the one who acted and
  never to an account that is off.
- **Doors:** `GET /api/work-center/tasks/setup` (the people this person may give to and the groups
  they write in, so a sheet offers nothing the server would refuse), `POST …/tasks/:id/give`,
  `PATCH …/tasks/:id` (title, description, priority, due date); the status door carries
  `expectedUpdatedAtIso`, and naming a new holder through it is the same hand-over.
- **On screen** (the least needed; the task screen itself is D-3): the buttons "نمی‌پذیرم" and
  "برگرداندن وظیفه" with a required reason, the line saying a task is about a record the reader
  cannot see, and the desk's quick button, which now follows the holder (`src/lib/taskSteps.ts`).
- Tests: `task_giving.test.ts` (66), `task_giving_http.test.ts` (5, real server), `taskSteps.test.ts`
  (5); deliberate faults: 110 of 110 caught. Browser, real server, 1280 light and dark: the seller
  sees "waiting to be taken", is asked for a reason, says no, and the task is back with the owner
  with the reason in its history; a task about a customer the seller cannot see shows no name.

Changed behaviour: a hand-over lands `open` for the new person instead of keeping the old state; an
unknown or foreign group id is refused instead of being dropped; the maker who is not the holder can
cancel, edit and hand on, but no longer advances the task; whoever says no to a task that is in no
shared group stops seeing it.

### D-2 (done): the people on a task and its steps

Migration `072_task_people_and_steps`: `people_json` and `steps_json` on the task's own row, so one
change of a task is one write, the time of the task moves with it, and a backup carries them with the
task. Rules in `server/services/taskParts.ts`; the pieces shared with making and moving a task stay in
`workCenterService.ts`.

- **Two places besides the holder.** A collaborator ("همکار") helps do the work; a watcher ("پیگیر")
  follows it. A person holds one place; the holder is never among them, and whoever becomes the
  holder (handed the task, given it back, or taking a free one) leaves the list in the same write.
- **Being on a task shows the task and nothing more.** The view filter gives the task to somebody on
  it, after the closures that hold for everybody (payroll, sensitive, warehouse scope, an account
  that is off). What the task is about still asks for the reader's own rights (D-1), so a collaborator
  who may not see the customer gets the task without the name.
- **Who puts people on.** Whoever shapes the task: its maker, its holder, whoever oversees it. The
  person must work here, must not be the holder, must be somebody the adder may give work to (the
  tie rule of D-1) and must be able to open the task once on it; each refusal says which. Anybody
  who sees a task may make themself its watcher, and anybody on a task may leave it, also after it
  is over. Nobody else takes another person off.
- **Overseeing narrowed.** The accountant oversees tasks of the books (`isFinanceOrAuditTask`), not
  every task they can see: being put on a task, or seeing it in a group, gives nobody the power to
  move it. A collaborator or watcher is offered no move of the task.
- **Steps** ("گام") are the work cut into pieces, at most fifty. Added by whoever shapes the task or
  collaborates on it; ticked and put back only by who does the work (holder, collaborators), with
  who and when kept while the tick stands; renamed or taken out by whoever shapes the task, or by
  the collaborator who added that step. A task with an open step is not finished: the refusal says
  how many are open and that a step can be ticked or taken out. Once the task is over its steps do
  not change. The progress a screen shows is the count of ticked steps, nothing else.
- **With a new task.** `people` and `steps` may be sent when the task is made, under the same rules;
  one refusal leaves no task behind.
- **Notices.** The person put on is told, and so is one taken off (the last thing they are told of
  it). Collaborators and watchers hear when the task is done or called off, if they can still open
  it. Following a task oneself tells nobody.
- **An account turned off** leaves the people of unfinished work, with the reason in the history;
  finished work keeps its record.
- **The conversation of the task** (stage C) is read by the people on it, because they see the task,
  and they follow it from the next message, like its maker and its holder.
- **Written down.** Every change of people or steps is a line in the task's history; people changes
  also go to the audit log, because they change who can read the task.
- **Doors:** `GET /api/work-center/tasks/:id` (the task with what the asker may do on it: `my.as`,
  the moves, and a yes or no for handing on, editing, setting people, following, adding, ticking and
  shaping steps, so a screen offers nothing the server would refuse), `PUT` and `DELETE
  …/tasks/:id/people/:userId`, `POST …/tasks/:id/steps`, `PATCH` and `DELETE
  …/tasks/:id/steps/:stepId`. Each change is written once however often it is sent.
- Tests: `task_parts.test.ts` (37), `task_parts_http.test.ts` (5, real server); deliberate faults:
  115 of 115 caught. No screen yet: the task screen is D-3.

Changed behaviour: the accountant no longer moves, cancels or hands on a task that is not about the
books merely because they can see it; a task with open steps cannot be marked done.

Left for later pieces: tasks that wait on other tasks, a step given to somebody as a task of its own,
the giver checking finished work, and raising an overdue task by itself (beyond the notice in D-6).

## 5. What the next stages add (subject to what each stage finds)

- **B. Groups on screen**: done, see 4b.
- **C. Conversations**: `conversations` (of a group, between people, or about a record),
  `conversation_messages` with a running number per conversation, replies, mentions, record links,
  earlier text kept on edit; `collab_files` with a check at every download; a mark per person for new
  messages; sending twice from a weak connection makes one message.
- **D. Tasks**: comments as the task's own conversation, people who follow, steps, accept / decline /
  send back, reminders on the server; private reminders and notes.
- **E. Work sessions and shift handover**: start and end of a person's working time as they say it,
  a handover that carries every open task and file and is acknowledged by whoever takes over. No payroll
  entry is made from it.
- **F. Notification centre**: text made at reading time against the reader's rights, snooze, quiet hours.
- **G. Island**: real state only, fed from the server.
- **H. Assistant**: personal, group and operational; every lookup through the access functions;
  permission-boundary tests with the fake model.
- **I. Memory of the business**: pinned decisions, and one timeline per record across modules.
- **J. Whole scenarios and speed.**

## 6. Decisions made here, and ones left to the owner

Made (can be changed):
- A pod is the group; no second subsystem.
- Standing groups are made by whoever runs the business; project and temporary groups by anyone.
- Two live groups may not share a name among the groups one person can see (a hidden group's name is
  not given away by a refusal).
- Full backups leave out other people's private personal data, as they already did for the assistant.

- Suggested groups are never made by themselves, and only whoever runs the business is offered them.
- A kind decides what a group may be tied to; one live or closed group per warehouse.
- A task with an open step cannot be marked done; whoever holds it may take a step out instead.
- The accountant oversees only tasks about the books; on any other task they stand like anybody.

For the owner, when the stage is reached:
- Should a full backup hold direct messages between two colleagues? (Default: only the maker's own.)
- How long are messages of a closed group kept?
- May a group manager remove other people's messages?
- Is the text of a taken-back message kept, and for how long? (Now: kept, read by no route.)
- May any colleague hand a task to any other? (Now: only within a shared group, from the head of a
  department to its people, or by whoever runs the business.)
