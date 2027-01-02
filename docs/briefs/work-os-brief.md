# BERIS WORK OS — COLLABORATION, COMMUNICATION, TASKS, MEMORY & LIVE ACTIVITY

> The owner's brief, kept word for word (received 2027-01-01). It is to be started after the redesign in progress,
> and only once every person has a workspace of their own (their own buttons, choices and screens).
> Where we are in it: `docs/CLAUDE_MEMORY.md`, section «صف کار».

This is a core product domain of Beris 2.0, not an optional chat module.
Act as a principal enterprise product architect, collaboration systems engineer, workflow architect, AI architect and senior implementation team.
Use the strongest available Claude coding model and maximum reasoning effort.
The objective is to turn Beris into an integrated operational environment in which people, teams, responsibilities, conversations, documents, tasks, reminders, work sessions and AI operate as one coherent system.
Do not build a generic messaging clone.
Build a work-centered collaboration operating system.

## 1. First inspect and reuse existing capabilities

Inspect:

* Existing user, role, permission and business models.
* WorkCenter, WorkPodBoard, comments, notifications and task-related functionality.
* Existing AI assistant and conversation architecture.
* Dynamic Island and activity signal system.
* File upload, audio, image, OCR and document handling.
* Audit log and business event mechanisms.
* Existing browser testing and seed tools.

Do not create duplicate subsystems where a sound implementation already exists.
Identify the real gaps, then implement them.
Do not repeat the previous full audit.

## 2. Build a coherent organizational relationship model

The system must understand relationships between:

* Businesses.
* Branches and organizational units.
* Teams.
* Users and memberships.
* Roles and job titles.
* Responsibilities.
* Reporting relationships.
* Delegation and temporary substitution.
* Active work assignments.
* Work shifts and sessions.
* Approval authority.
* Permissions and data scopes.

A person may:

* Belong to several teams.
* Have multiple responsibilities.
* Work across authorized branches.
* Participate in a project outside their permanent team.
* Receive temporary delegation.
* Change active work context.

Keep organizational relationships separate from security permissions.
Being a team member, manager, follower or conversation participant must not automatically grant access to every underlying business record.

## 3. Create Beris Spaces

Spaces are persistent work environments, not merely chat groups.
Support:

* Department spaces.
* Team spaces.
* Branch spaces.
* Project spaces.
* Temporary operational spaces.
* Record-linked spaces for customers, suppliers, products, invoices, purchase orders, tasks, shifts and other business records.
* Private personal workspace.
* One-to-one and group conversations.

Each space should have appropriate:

* Members.
* Owners and moderators.
* Purpose and description.
* Conversations.
* Pinned decisions.
* Shared files.
* Tasks.
* Announcements.
* Activity history.
* Access rules.
* AI context.

Make space creation simple. Prevent unnecessary channel proliferation.
Provide useful default spaces based on business configuration and actual responsibilities.

## 4. Build rich conversations

Support:

* Real-time text messages.
* Replies and threaded conversations.
* Mentions and references to users.
* Reactions.
* Quoting.
* Image uploads.
* Voice messages and recordings.
* Audio transcription.
* Document and file uploads.
* Video attachments where technically appropriate.
* Searchable conversation history.
* Message pinning and bookmarks.
* Editing with revision history.
* Safe deletion and archival policies.
* Read and delivery states where appropriate.
* Unread counters.
* Notifications and preferences.
* Mobile-friendly recording and upload.

Support both contextual conversations and ordinary team conversations.
Do not mix chat messages with immutable accounting or audit events.
A user must be able to open a customer, invoice, product, task or other supported record and see its relevant conversation without searching multiple unrelated channels.
Make it possible to move a message into another appropriate context while preserving its source reference and history.

### Attachments

Attachments must be:

* Stored safely.
* Associated with their parent record or conversation.
* Permission-checked at download time.
* Scanned or validated where practical.
* Supported by upload progress and retry.
* Protected against cross-business access.
* Available in relevant activity history.

Support interrupted and resumable uploads for large files where practical.

## 5. Build a complete task and responsibility engine

A message is not a task. Create a real task lifecycle.
A task should support:

* Title and detailed description.
* One clearly accountable owner.
* Collaborators.
* Watchers.
* Assignment to a team when appropriate.
* Start and due dates.
* Priority.
* Status and progress.
* Checklists and subtasks.
* Dependencies.
* Recurrence.
* SLA and escalation.
* Attachments and evidence.
* Comments and threaded discussion.
* Activity history.
* Approval or verification.
* Reassignment and delegation.
* Completion and reopening rules.

Users must be able to create tasks from:

* Messages.
* Comments.
* Files.
* Photos.
* Voice recordings.
* AI recommendations.
* Business documents.
* Existing work screens.

Preserve the source link and context.
A task assigned to another person should have a clear accepted, pending, declined or returned state where appropriate.
Do not allow arbitrary task assignment to bypass responsibility or authority rules.
Support personal tasks, private reminders and team tasks with distinct visibility and ownership.

## 6. Build personal desk, notes and reminders

Every user needs a personal workspace.
Include:

* Private notes.
* Personal tasks.
* Reminders.
* Recurring reminders.
* Snooze.
* Follow-up dates.
* Saved messages.
* Bookmarks.
* Personal files.
* Daily and weekly agenda.
* Focus and availability status.
* My active responsibilities.
* My work history.

Support natural-language capture such as:
"Remind me tomorrow at 9 to call supplier X."
AI may prepare the reminder, but the user must confirm ambiguous dates or times.
Make the distinction between private personal data and business-shared data explicit.
A private note must not silently become visible to a manager or business administrator.

## 7. Integrate work sessions and shift handover

Connect collaboration to the operational work-session model.
At the beginning of a shift:

* Show the relevant branch and responsibility.
* Show open tasks and unresolved issues.
* Show incoming handovers.
* Show important announcements.

During a shift:

* Record relevant work activity.
* Track assigned tasks and approvals.
* Support collaboration and escalation.

At shift end:

* Prepare unfinished task summaries.
* Show open orders, unresolved incidents and pending approvals.
* Allow attachment of photos, voice notes and handover comments.
* Let the next responsible user accept the handover.

Distinguish planned shifts, actual work sessions and attendance.
Do not automatically create payroll entries without explicit policy and authorization.

## 8. Build a permission-aware collaboration notification center

Create a unified notification center with:

* Direct messages.
* Mentions.
* Assigned tasks.
* Task updates.
* Approval requests.
* Document changes.
* Shift alerts.
* Handover requests.
* Important business events.
* AI-generated warnings that have reliable supporting evidence.

Support:

* Priority.
* Grouping.
* Read/unread.
* Snooze.
* Mute.
* Quiet hours.
* Per-space preferences.
* Escalation for critical unresolved work.
* Notification history.

Avoid notification overload.
Use intelligent grouping and digest delivery.
Never show sensitive message content to an unauthorized user through a notification preview.

## 9. Build the live Dynamic Island integration

Dynamic Island is a persistent live-activity surface, not a decorative notification button.
It must respond to the user's active context and current work.
Examples:

* Recording a voice note.
* Uploading several images.
* Importing a large product catalog.
* Processing an invoice.
* Syncing offline work.
* Waiting for an approval.
* Running a report.
* Completing a task.
* Preparing a shift handover.
* Receiving a critical work alert.

It should:

* Show the most relevant activity.
* Preserve multiple simultaneous activities.
* Show real progress, never fabricated percentages.
* Expand to contextual quick actions.
* Offer retry, resume, open, pause or cancel when supported.
* Respect the active user, business and permission context.
* Avoid leaking private content or information from another user's session.
* Remain lightweight and performant.
* Be accessible to keyboard and touch users.

The island must communicate with real application events and operation states.
Do not hardcode fake progress or merely animate visual states.

## 10. Build context-aware AI collaboration

Integrate the existing Beris AI Core.
Provide three distinct contexts:

### Personal assistant

Understands the current user's allowed tasks, personal preferences, authorized history and work context.

### Space assistant

Understands the shared content and authorized history of a specific space.

### Operational agent

Can prepare and execute permitted application actions through deterministic business services.

Capabilities:

* Summarize conversations.
* Extract decisions.
* Identify action items.
* Suggest task assignments.
* Convert voice notes into drafts.
* Explain a document's current status.
* Search permitted business history.
* Summarize shift handovers.
* Find unresolved work.
* Identify repeated issues.
* Draft announcements and reports.
* Detect potential bottlenecks.
* Recommend next steps.
* Answer questions using linked source records.

Every AI result should preserve references to relevant sources.
AI context must be scoped and refreshed when:

* User changes.
* Business changes.
* Space changes.
* Role or responsibility changes.
* Branch changes.
* Work session changes.
* Permissions change.

Do not share private conversations or memories with teams.
Do not let AI bypass permission checks.
Do not perform irreversible transactions without explicit authorization and confirmation.
Build permission-boundary tests for AI retrieval and tool execution.
Use deterministic mocked AI tests for CI; test real providers separately.

## 11. Build organizational memory and contextual history

Create an integrated history for each important business object and collaboration space.
For example, a customer record should show, where authorized:

* Related conversations.
* Important comments.
* Tasks.
* Agreements.
* Attachments.
* Decisions.
* Sales and payment events.
* Follow-ups.
* Relevant AI summaries.

Maintain two distinct forms of history:

1. Immutable audit/business events.
2. Editable conversations and user-generated content with revision history.

Support search across authorized messages, documents, tasks and records.
The AI should be able to answer questions like:
"Why did we choose this supplier?"
and return the actual decision, people involved, date, supporting documents and relevant conversation.
Never invent missing history.

## 12. UX and interaction principles

The interface must feel like one integrated work environment.
The user should be able to:

* Start a conversation from the current record.
* Assign a task without leaving the current screen.
* Add a comment beside a document.
* Record and send audio quickly.
* Save a private note.
* Set a personal reminder.
* Ask AI about the current work.
* Follow the result through Dynamic Island.

Use contextual panels, floating windows and controlled glass surfaces.
Avoid a cluttered collection of independent pages.
Use the desktop for complex work and mobile for fast essential actions.
Keep a simple mode that genuinely minimizes cognitive load.
Preserve RTL Persian usability and keyboard access.

## 13. Security, privacy and data integrity

This area is critical.
Implement:

* Business-level tenant isolation.
* User and space membership checks.
* Object-level authorization where needed.
* Branch and warehouse scopes.
* Permission-aware search.
* Permission-aware AI retrieval.
* Attachment access validation.
* Safe file handling.
* Audit of important actions.
* Rate limits and abuse prevention.
* Expiring delegation.
* Safe conversation retention and deletion policies.
* Session isolation.
* Notification privacy.

A reporting relationship does not automatically grant private-message access.
A team administrator must not silently inherit access to personal notes.
Define clearly which data is:

* Private personal data.
* Shared team data.
* Business-owned operational records.
* Immutable audit data.

Make retention and access policies explicit.

## 14. Test with realistic multi-user scenarios

Expand the existing disposable test factory.
Build scenarios involving at least:

* One owner.
* Two managers.
* Two branches.
* A sales team.
* A purchasing team.
* Warehouse workers.
* An accountant.
* An HR user.
* Several users with multiple responsibilities.
* Temporary delegation.
* Concurrent work sessions.

Test complete scenarios:

1. A seller discusses an invoice with the buyer and manager through a contextual conversation.
2. A buyer uploads a supplier quotation and asks AI to extract its items.
3. AI creates a draft task for the purchasing team.
4. The manager assigns a task and the recipient accepts it.
5. The warehouse employee posts photos and a voice note as completion evidence.
6. The task updates the relevant work space and record history.
7. The Dynamic Island shows the actual current status.
8. A user leaves the organization or changes roles; their former access is revoked immediately.
9. Two users edit the same task or document concurrently.
10. A user creates a private reminder and another user cannot access it.
11. Shift handover preserves all unresolved tasks and files.
12. AI search cannot retrieve records outside the active user's scope.
13. Offline message sending retries without duplicates.
14. Search respects the user's permissions.
15. A user changes businesses or accounts on the same device and receives no previous user's cached content.

Add tests for upload failures, interrupted sessions, notification privacy, message revisions and deletion policies.
Run on desktop and mobile.

## 15. Implementation and delivery

Do not attempt one giant implementation.
Use independent, coherent stages:

A. Data model, tenant security and authorization.
B. Organizational spaces and membership.
C. Conversations, threads and attachments.
D. Tasks, comments, assignment and reminders.
E. Work sessions and handovers.
F. Notification center and real-time delivery.
G. Dynamic Island integration.
H. Personal, space and operational AI.
I. Organizational memory and cross-module context.
J. Full end-to-end testing and performance refinement.

The order may be adjusted when dependencies require it.
Build actual working capabilities, not placeholder screens.
For each stage:

* Add tests.
* Run tests.
* Validate in a browser.
* Review the diff.
* Commit separately on the working branch.
* Confirm SHA and clean working tree.

Continue autonomously through safe, independent work. Do not stop at documentation.
Do not directly modify main. Push tested work and open a Pull Request for review.

## 16. Communication

Provide concise Persian progress updates only:

* Capability delivered.
* Important user workflow now working.
* Tests and browser scenarios passed.
* Commit SHA.

Do not overwhelm the owner with long technical reports.
The objective is a coherent and genuinely useful work operating system.
Begin with repository inspection and implementation.
