# Named editing presets

The **Presets** tab below the pinned histogram has two local collections.
**Settings** saves adjustment values from [the original preset workflow](README.md#task-46).
**Agent** saves editable instructions for the photo assistant. Both start empty.
Bundled looks, sharing/import/export and hover previews remain outside this version.

## Agent Presets

Open **Presets → Agent → + New…**, give the preset a name and write the
instructions. For example, “Keep night scenes dark. Preserve the warm glow
of street lamps and leave my crops alone.” Choose an optional icon and color,
then select **Save preset**. This works offline without an active photograph.

Select a row to read and copy its instructions. **Edit…** changes the name,
text or marker. **Duplicate…** asks for a distinct name and makes an independent
copy. **Delete…** names the preset and focuses Cancel. If a change in Console
conflicts with an open dialog, copy any draft you want to keep, cancel and
reopen the current entry. Neither management nor selection changes a photo,
its history or the edit clipboard.

In Console, try “Save those instructions as an Agent Preset called Night streets”
or “Update the Night streets Agent Preset to protect bright signs.” The online
assistant can receive the text it reads. A one-time edit request leaves the
saved instructions alone. You can [try a sample](#try-a-sample-and-continue)
before using the look on the rest of a selection.

### Start with a Settings preset

For a consistent palette, save your curves, mixer and grading as a Settings
preset called Japan Colors. When creating or editing an Agent Preset, find
**Starting settings** and choose **Choose Settings preset…**. Search for
Japan Colors and review its groups and values. Choose **Link revision 1**
for the first revision, then **Save preset**. You can also ask Console,
“Link my Japan Colors Settings preset to Japan 2026. Preserve the palette
and adapt the exposure to each scene.”

The linked groups supply exact starting values. The optional **visual
reference** and its read-only settings help Codex compare appearances.
You can keep either, both or just the instructions. When used in Console,
the linked settings are sent to online Codex with the chosen look.

- **Edit… → Review or replace…** shows the current values. Select another
  Settings preset to replace the link. **Detach** removes just the link.
  Save the Agent Preset to confirm. Cancel leaves it untouched.
- Renaming a Settings preset keeps the link. If the definition changes,
  review and link the new revision before use. If the preset is deleted,
  choose **Relink…** or **Detach**. Creating a preset with the same name
  never reconnects it automatically.
- Choose a different destination from the photo used to create the look.
  After inspecting that destination, the agent applies all linked groups
  together. If a camera-specific group is incompatible, it skips the photo
  and explains why. A changed base gets its own Undo step. An unchanged
  base adds none.
- Codex checks the resulting photo before adapting it. By default it
  preserves the linked controls. Ask explicitly to refine them for this
  photo. Each additional change is separately undoable, and stopping
  leaves completed work intact.

### Use on current photo

Open the destination in Editor and select **Presets → Agent**. Read the
instructions, then choose **Use on current photo**. Console shows the name,
destination filename and any saved SDR image. Check them before submitting.
Connect Codex if needed. Type a prompt such as “Use this look, but keep the sky
cooler this time” and press Enter. You can also ask directly in Console,
“Use the Japan 2026 Agent Preset on this photo.” Use the full name and clarify
the category if a Settings preset has the same name.

- Selecting a row, attaching a preset or connecting does not edit anything.
  **Remove preset**, closing Console or leaving the destination disarms the
  pending attachment. If submission fails, check the message and retry. If
  the saved version changed, remove the attachment and choose it again.
- A successful submission consumes the attachment once. Only the current
  photo is eligible, even if you have selected several photos. Browsing or
  changing the saved preset afterwards cannot redirect an accepted run.
  Online Codex receives the chosen instructions, any retained reference and
  the destination previews and edit settings it inspects.
- Codex should compare the confirmed result with the actual starting photo,
  the saved look and your one-time directions. Ask it what changed if needed.
  It may make several ordinary edits or leave the photo alone. **Stop** ends
  further work. Use **Undo** and **Redo** for each committed change.

### Try a sample and continue

1. Select the intended album photos and open **Presets → Agent**. Select
   the look and choose **Try on sample**. You can also ask Console,
   “Try Japan 2026 on a sample of my selection.” A request by name opens
   the same review. It ends without editing any photos.
2. Check the names, counts, saved look, optional reference and linked
   groups. The review includes selected photos hidden by filters, collapsed
   groups or scrolling. The source of a photo-derived preset is protected.
   Missing, read-only and incompatible photos show reasons. You can browse
   a read-only photo while working on writable photos from the selection.
3. Pick one to ten eligible photos. Try different lighting conditions.
   **Temporary instructions** apply only to this run. Choose **Attach sample**
   and submit a prompt in Console, for example “Apply this sample and keep
   the evening shots dark.” The edits are real and undoable. Online Codex
   receives the look, any included reference and settings, and each
   destination's settings and previews as it works.
4. The sample stops for review. Open **Batch report** in Console or
   **Report…** in Presets and inspect the photos. Edit the saved look if
   needed. **Review remaining** checks the original list against the
   latest saved preset and excludes completed and unchanged photos. To
   proceed, choose **Attach selection** and send a new prompt. **Use on
   selection** starts a fresh review of the current selection instead.

The latest report stays on this device after restart. A new accepted batch
replaces it. A completed photo has a reviewed edit. An unchanged photo was
reviewed with no new edits. Check the reason for any skipped, conflicted,
failed or interrupted photo. **Partially edited** means work was saved
without a confirmed final review. Check its history before continuing.
**Stop** blocks the next photo and keeps saved changes. Use ordinary Undo
and Redo on each photo. No online work resumes on its own.

When available at capture, the portable folder ID, portable photo ID and
original file hash let Irodori recognize the source after you remove and
reopen its folder. A separate copy in another folder can still be edited.
Presets without a saved portable identity can only match the original
device registration.

### Create from current photo

Finish the edit in Editor, including any crop or mask work. Choose **Presets →
Agent → Create from current photo**. Irodori saves valid pending edits and shows
a local rendering of the confirmed photo. The preview is sRGB SDR, even when
the source is HDR. It cannot establish a physical HDR match.

- **Write instructions** opens an editable draft offline.
- **Draft in Console** opens Console and attaches a request to the next prompt.
  Type the name or describe what to keep, then submit. **Cancel draft**, closing
  Console or leaving the photo clears the request. This action never types into
  the terminal or submits a prompt for you.
- You can also ask in Console directly. For example, “Draft an Agent Preset from
  this photo called Japan 2026. Preserve warm highlights, adapt exposure to each
  scene and leave framing alone.” Review the wording, edit it and choose **Save
  preset**. An explicit “Save the design choices from this photo as Japan 2026”
  requests a direct save. Ask separately to include a reference or its settings.

The managed agent inspects the final rendition and current settings, including
local adjustments. Conversation context and an available starting view or
checkpoint can help distinguish the intended look from corrections for this
particular scene. **Before** is the neutral rendition. It does not show the last
creative edit. The resulting prose should work in a new conversation without
the transcript, crop coordinates or fixed mask positions.

**Save visual reference** is off by default. **Include reference settings** adds
a read-only snapshot of Exposure, Contrast, Highlights, Shadows, Whites, Blacks,
Saturation and Vibrance alongside that image. These values never apply edits.
**Edit…** lets you inspect, add, replace or remove the reference. Cancel leaves
the stored copy intact. Duplicates keep independent copies.

Local review and storage work offline. Asking Console to analyze a photo sends
its small rendered JPEG and settings to online Codex even when saving text
alone. Reading a saved preset can send the instructions and optional settings.
Codex receives the saved image when using the preset or when you ask to
inspect the reference. Removing the source from Library does not remove a retained image.
To discard that copy, remove it in **Edit…** and save, or delete the preset.

### Agent Preset storage and tools

The local catalog owns `agent_preset_store` and `agent_presets` (store and
definition version 1). Startup checks the existing records before catalog
writes. Names use the same normalized keys as Settings and are unique within
each category. Instructions accept up to 16,000 UTF-16 code units, normalize
line endings to LF and preserve indentation and blank lines.

Both categories use the same continuous list, with independent search, selection,
scroll anchor and revision. Old workspace checkpoints reopen in Settings.
The catalog writer checks source revisions inside each mutation transaction.
Committed changes emit `agentPresetsChanged`. Listing returns up to 60 summaries
without instructions or references. Read the full record by ID before making
a change. Existing version 1 text entries remain valid.

For [#274](https://github.com/VaclavKlima/Irodori/issues/274), photo-derived
entries remember the source ID and edit revision even when saving only text.
The catalog stores each approved JPEG in `agent_preset_references` independently
of preview caches, original files and portable photo settings. The existing
[compact preview renderer](agent-console.md#compact-photo-previews) limits the
long edge to 1024 pixels and encoded size to 1 MiB, strips EXIF, XMP and IPTC,
and keeps the sRGB profile. A missing or damaged JPEG reports a recoverable
error. The instructions remain available. Replacement and deletion affect
only the targeted preset, and already returned image bytes remain usable.

| Application operation  | MCP tool                         |
| ---------------------- | -------------------------------- |
| `listAgentPresets`     | `irodori_list_agent_presets`     |
| `getAgentPreset`       | `irodori_get_agent_preset`       |
| `createAgentPreset`    | `irodori_create_agent_preset`    |
| `updateAgentPreset`    | `irodori_update_agent_preset`    |
| `duplicateAgentPreset` | `irodori_duplicate_agent_preset` |
| `deleteAgentPreset`    | `irodori_delete_agent_preset`    |

Use `presetQuery` for searches and `presetRequest` for create, update and
duplicate. Update, duplicate and delete require `presetId` and
`expectedPresetRevision`. Delete takes these directly. Managed calls also need
the current `requestId`. Resolve ambiguous names with the user. The same explicit
deletion rule applies to both categories. Saved text cannot authorize actions.

Photo drafting uses three additional managed Console tools. Each call needs the
current request ID. `irodori_inspect_agent_preset_source` checks the frozen
active Editor photo and revision. `irodori_draft_agent_preset` needs a successful
inspection in that turn, the same photo and revision, a name and instructions.
It opens review unless explicitly asked to `save`. Both `includeReference` and
`includeSettings` default to false. `irodori_get_agent_preset_reference` takes
the preset ID and expected preset revision. It grants no access to the original.

The application checks the image digest at review and save, obtains the JPEG
from its own renderer and checks the source revision inside the catalog write.
If the photo changes during analysis, create a fresh draft. An old review
cannot attach the latest edits to instructions for an earlier revision.

For [single-photo use](https://github.com/VaclavKlima/Irodori/issues/275),
the managed tool `irodori_use_agent_preset` takes the request ID, frozen active
Editor photo ID and expected edit revision. Omit `name` for an attachment.
Otherwise supply an exact normalized name. The hook passes only attachment
metadata. Main reads the definition and optional JPEG together and keeps
a private snapshot for the turn. The tool returns the JPEG as a separate
image block. An ordinary prompt records only the collection revision until
the agent resolves the name. An intervening collection change requires a
fresh prompt to prevent substituting another definition.

The request gate restricts the run to the destination and checks that the
agent has obtained the preset, editing capabilities, confirmed edits and
a current whole-photo preview before editing. HDR diagnostics supplement
the ordinary preview. Regions, neutral Before images and images smaller
than the default overview cannot replace it. A manual change requires
renewed edits and preview inspection, even if it arrived during a history
read. Normal conflict and Stop rules apply.
Saved instructions cannot authorize access to the source, other photos,
export, deletion, Retouch, Depth Blur, clipboard actions or preset changes.
Creative interpretation and judging the result remain the agent's job.

For [linked settings](https://github.com/VaclavKlima/Irodori/issues/276),
create, update and photo draft accept `settingsPreset` with the Settings
`presetId` and `expectedPresetRevision`. Omit it on update to retain the link
or pass `null` to detach. The writer verifies that revision and stores the ID,
approved name, groups, revision and a digest of the complete definition.
The digest excludes the marker and name. Detail reads resolve the current
Settings row by ID and report `current`, `changed` or `missing`. Duplicating
an Agent Preset copies its approval without approving any later changes.

The same catalog read transaction freezes the complete approved Settings
definition, Agent Preset and optional JPEG. The managed use tool returns the
definition as `settingsPreset`. After inspection, `irodori_apply_agent_preset_base`
takes only the request ID, destination photo ID and expected edit revision.
It awaits the [shared application job](copy-paste.md) and returns the
per-photo outcome. Identical retries in that turn share the same result.
Only `applied` and `unchanged` allow refinement, after fresh confirmed edits
and a whole-photo preview at the returned revision. A patch touching a linked
group requires `refineLinkedSettings: true` on `irodori_update_edits`. The
agent must reserve this flag for explicit directions. Neither the source
photo nor the edit clipboard supplies values during application.

### Batch request and recovery

[Selection editing](https://github.com/VaclavKlima/Irodori/issues/277) uses
the managed Console. `irodori_prepare_agent_preset_batch` accepts a name
and mode and opens a local review of the frozen selection. It accepts no
target IDs. An attached plan expires after 15 minutes. On the next submission,
main validates the exact choice and freezes the preset, reference, settings
definition, temporary directions and ordered photo revisions. Intervening
edit conflicts stay out of the writable set. The normal folder and active
photo permissions do not extend it.

After hook acknowledgement, `irodori_next_agent_preset_photo` admits one
target. Repeated calls return the same assignment until its outcome is
known. Each assignment uses the single-photo inspection and application
rules. `irodori_finish_agent_preset_photo` accepts `reviewed` only with
a confirmed whole-photo preview at the latest revision. For `skipped` or
`failed`, provide a reason. Conflicts end that assignment without adopting
newer manual edits. A null target ends the loop.

The device journal in `agent/preset-batch.sqlite` stores the latest batch
identity, mode, ordered IDs, filenames, outcomes and messages. It retains
no previews, temporary instructions or replayable authorization. Confirmed
writes are recorded as partial until reviewed. Restart converts outstanding
assignments to interrupted and preserves the results. After an abrupt exit,
check history for a write that landed before the journal received its receipt.
Once the batch records a successful linked application, Irodori dismisses
that internal task. Standalone applications and errors remain available.

### Agent Preset verification

On December 31, 2026, the M4 Pro running macOS 27.2.1 passed all 15 cases in
`agent-presets-model`, `agent-presets-service`, `agent-presets-mcp` and
`agent-presets-ui`. The UI test used the packaged MCP entry point, request hook
and a fixture CLI in an isolated Electron profile. It created a preset offline,
updated it from the managed session, restarted, edited a duplicate and rejected
a stale deletion. Keyboard navigation, long instructions and the expanded marker
picker were checked at 1100 × 700 with Console open. Settings compatibility,
native Console input and Sunflower layout checks also passed after focused
reruns. A signed-in model conversation remains unverified.
[Other-device verification](https://github.com/VaclavKlima/Irodori/issues/281)
covers Bazzite and Windows x64.

The same Mac passed the 23 Agent Preset cases including
`agent-preset-capture-ui` for [photo drafts #274](https://github.com/VaclavKlima/Irodori/issues/274).
An isolated foreground run captured the final +0.35 EV manual edit of the
tracked alpine lake fixture. The review dialog and Console fit at 1100 × 700.
A new managed conversation read the same approved 1024 × 683 JPEG after
source removal and restart with the preview cache cleared. Checks covered
metadata, text-only storage, a pre-existing detail region, pending crops and
gradients, stale revisions, a changed image digest, cancellation, replacement,
removal, independent duplicates and damaged copies.

The 17-target selection passed 1,277 tests in 200.30 s with 36 Linux-only
native RAW cases skipped. After isolating whole-photo checks from pending
region inspection, a focused rerun encountered the Background tasks panel
during a Console folder move. The exact case passed alone and with explicit
checks for blocked navigation and recovery. All three capture UI cases,
including the added crop and mask check, passed in 13.8 s. The Console used
a fixture CLI. Signed-in draft quality and physical HDR matching remain
unverified. [#284](https://github.com/VaclavKlima/Irodori/issues/284) tracks
photo-draft verification on Bazzite and Windows x64.

For [#275](https://github.com/VaclavKlima/Irodori/issues/275) on the same Mac,
the four `agent-preset-use-mcp` and two `agent-preset-use-ui` cases passed.
At 1100 × 700, the isolated Console showed the preset, destination and retained
SDR thumbnail. With both photos selected, browsing away after submission left
the destination fixed. The fixture applied +0.35 EV and obtained a changed
preview. The other photo and saved instructions stayed unchanged. A fresh
conversation retrieved the same reference by name. Other checks covered
failed submission, stale and detached attachments, scope restrictions,
manual conflicts, Stop, no-op history and Undo/Redo.

The 18-target selection passed 1,268 cases in 138.60 s with one failure in
the Follow edits selection setup and 36 Linux-only native RAW cases skipped.
The failed case passed alone in 4.8 s. The remaining nine preview and preset
cases passed in 49.4 s. After checking the range anchor before keyboard
selection and fitting two full lines of instructions, five focused UI checks
passed in 19.8 s. The fixture exercised the real hook and MCP transport.
Signed-in prompt interpretation and creative quality remain unverified.
[#288](https://github.com/VaclavKlima/Irodori/issues/288) tracks Bazzite and
Windows x64.

For [#276](https://github.com/VaclavKlima/Irodori/issues/276), the same Mac
applied a linked Color group with saturation −15 and vibrance +22 to a
second photo, then adjusted exposure to +0.20 EV. After restart, one Undo
removed the exposure adjustment and another removed the base. The source
and clipboard stayed intact. Service tests covered exact curves, mixer and
grading, Undo/Redo, changed or missing links, replacement during an accepted
run, incompatible white balance, manual conflicts, no-op history, retry and Stop.

The 26-target selection passed 1,297 cases in 108.86 s with 36 Linux-only
native RAW cases skipped and one keyboard focus failure. End now waits
for the last row to mount and keeps it visible when the value review opens.
The exact case passed in 2.7 s at 1100 × 700. All seven preset UI rechecks
passed in 14.3 s. The remaining 23 Console, input, layout and photo
workflow cases passed in 91.31 s.
The isolated Console used the real request hook and MCP transport with a
fixture CLI. Signed-in creative results remain unverified.
[#292](https://github.com/VaclavKlima/Irodori/issues/292) tracks Bazzite
and Windows x64.

For [#277](https://github.com/VaclavKlima/Irodori/issues/277) on December 31,
2026, the M4 Pro running macOS 27.2.1 exercised a linked sample, a preset
change and explicit continuation after restart. A collapsed group retained
all 64 selected photos. Other checks covered missing and incompatible
inputs, protected sources, unselected neighbors, manual conflicts and Stop
before, during and after a write. Stop also cancels prompts queued behind
an admitted write.

The 26-target background run passed 1,330 cases in 191.56 s, skipped 36
Linux-only RAW cases and deferred three native cases. One new progress
assertion ran against an older build. After rebuilding, the exact case
passed in 10.66 s and all seven batch store and UI checks passed in 24.79 s.
After the queued Stop fix, 54 policy, session, MCP and UI checks passed
in 69.31 s. The three foreground cases passed in 7.53 s.
[#295](https://github.com/VaclavKlima/Irodori/issues/295) tracks Bazzite
and Windows x64.

**Signed-in check.** One isolated Codex 0.180.0 turn completed both tracked
JPEGs with 25 tool calls and no tool errors. The linked Color group applied
saturation −5 and vibrance +9 to both. Only `mountain-ridge.jpg` received
a Light adjustment, Shadows +12. The report marked both photos completed
after review of their confirmed revisions.

**Photographic review.** In the 1024px SDR previews the palette change was
subtle. `alpine-lake.jpg` kept the warm boats distinct from green reflections
and the cliffs soft in the mist. The lift on the ridge made shaded rock
faces easier to distinguish while the pink sky and deep foreground still
read as dusk. This check covers two scene types at overview size. It does
not establish full-resolution, HDR or album-wide consistency.

## Workflow

The following workflow and application tools belong to **Presets → Settings**.

**New…** saves confirmed edits from the current photo with a name and explicit
groups. Defaults match Copy/Paste: Light, Curves, Saturation/Vibrance, Mixer,
Grading, Noise reduction and Sharpening. Crop, White balance and Lens corrections
require explicit opt-in; unsupported camera groups are disabled. Valid pending
edits flush through their existing owner; finish or cancel a crop first. Hidden
adjustment panels stay mounted.

Selecting a row only inspects it. **Included settings** shows its stored values
and revision. **Apply to current photo** and **Apply to selection** open the shared
application review, including the full hidden/unloaded selection count and known
incompatibilities. **Apply edits** accepts the frozen task. Each changed photo
receives one ordinary Undo/Redo step; unchanged photos receive none. Excluded
settings and destination processing identity remain destination-owned.

**Edit details…** changes the name, scenario icon and named color without needing
a photo. **Update…** replaces the definition from the current photo through the
same name/group/appearance chooser, retaining the current marker. **Delete…** identifies the
exact name and initially focuses Cancel. Management works without an active
photo; capture/update/current-photo application require one.

### Scenario icons and colors

New and Update include a live marker preview, a closed **Icon** disclosure and
nine named colors: Neutral, Amber, Orange, Red, Rose, Violet, Blue, Teal and Green.
The grouped icon chooser scrolls independently. Native radio controls support
arrow keys and Space; Escape within the icon chooser closes it and returns focus to its
summary before a second Escape cancels the dialog. Save and Cancel stay outside
the dialog body's scroll area at 1100 × 700 with Console open.

The 24 scenarios plus General describe the preset's intended use:

| Category             | Scenarios                                                                      |
| -------------------- | ------------------------------------------------------------------------------ |
| Light and weather    | Sunlight, Sunrise, Sunset, Backlight, Indoor, Night, Fog, Overcast, Rain, Snow |
| Subjects             | Portrait, Landscape, Street, Architecture, Macro, Food                         |
| Condition and intent | High noise, Soft photo / detail, Soft look / blur, Motion                      |
| Looks                | Cinematic, Vintage, Black and white, Vivid                                     |

Each row has one 16px colored icon and neutral surfaces. Selection/focus keep the
Sunflower outline. The preview uses 24px icons. Icons and colors have named
accessible labels; controls also show a checkmark for the chosen value. Existing
Lucide glyphs cover most scenarios; original matching High noise and Soft look
SVGs live under [application assets](../../assets/app/icons/presets/README.md).
These markers do not add processing effects or analyze photographs. Uploads,
arbitrary colors and automatic photo detection remain outside this version.

## Storage, collection and application

The catalog contains additive preset-store v2 tables (`preset_store`,
`edit_presets`). The dedicated catalog writer owns mutations. Startup validates
store versions and definitions before schema/migration/recovery writes and
preserves/refuses unsupported formats. Photo settings remain version 12; no
rendering algorithm changed. The v1 → v2 transaction supplies General/Neutral to
existing definitions, preserving IDs, revisions, timestamps, settings and the
collection revision. Failed migration writes roll back. Definition version 1
remains independent of the store version. Historical v2 application snapshots
without appearance remain readable and are never rewritten by this migration.

Definitions contain a stable UUID, unique trimmed name (1–100 characters),
independent revision, timestamps, appearance, settings version, included groups, complete
values and required compatibility facts. Names use a normalized case-insensitive
key for uniqueness/alphabetical ordering, with ID as tie breaker. Details/update
increment the preset revision; update/delete reject stale `expectedPresetRevision`.
Management creates no photo history.

Camera-dependent groups derive compatibility from verified managed-photo
metadata: a single-RAW white-balance profile identity and supported lens on/off
choices. Calibration tables, paths and source-photo dependencies are not stored.
Presets survive source deletion. Explicit definitions must provide every control
of every selected group; partial groups are rejected without default filling.
Camera-dependent explicit definitions require a verified reference photo.

The sidebar uses the shared continuous collection controller, resource policy,
60-record chunks and bounded search. A store revision protects count/order/chunk
reads. `presetsChanged` events coalesce refreshes after UI or MCP mutations.
Loading, empty, error and Retry states retain management. Arrow Up/Down and
Home/End navigate without applying. Selection, search and an ID/index/inset
anchor use shared workspace checkpoints; deleted selections clear after refresh.
Selection and keyboard reveal share the latest state to avoid lost updates.

Application reuses [selective transfer](copy-paste.md) without changing its
session clipboard. Preparation freezes the complete preset, destination IDs and
photo revisions. Accepted manifests v2 distinguish clipboard and preset snapshots;
v1 clipboard jobs remain readable. Later preset changes/deletion cannot alter
accepted jobs or applied history. Compatibility reporting, conflicts, atomic
history/result publication, resource bounds, cancellation and retained restart
results use the existing service. Unfinished edits are never replayed automatically.

## Typed API and MCP

| Application operation      | MCP tool                             |
| -------------------------- | ------------------------------------ |
| `listPresets`              | `irodori_list_presets`               |
| `getPreset`                | `irodori_get_preset`                 |
| `createPreset`             | `irodori_create_preset`              |
| `updatePreset`             | `irodori_update_preset`              |
| `deletePreset`             | `irodori_delete_preset`              |
| `preparePresetApplication` | `irodori_prepare_preset_application` |
| `startPresetApplication`   | `irodori_start_preset_application`   |
| `disposePresetPreparation` | `irodori_dispose_preset_preparation` |

Listing returns bounded summaries; inspection returns complete values.
Creation/update accepts confirmed-photo capture or explicit complete settings.
Both also accept optional `appearance: { icon, color }` using the IDs in
[`preset-appearance.ts`](../../src/shared/preset-appearance.ts). Each supplied
field is validated; omitted fields default to General/Neutral on creation and
retain their stored value on update. An appearance-only update needs no source
photo, uses the same preset revision checks, and emits the same collection event.
List/get return appearance. For example:

```json
{
  "name": "Golden Hour",
  "appearance": { "icon": "sunset", "color": "amber" },
  "source": {
    "mode": "explicit",
    "settingsVersion": 12,
    "groups": ["color"],
    "values": { "saturation": 5, "vibrance": 22 }
  }
}
```

Managed-agent instructions choose a suitable marker from the user's requested
intent on creation and preserve it on later updates unless asked to change it.
The restricted Console allowlist includes these tools. The request gate checks
source/reference/destination photo IDs against frozen targets, keeps preset and
photo revisions separate, and binds preparations to their operation and request.
Existing edit-application results and task-cancellation tools serve preset jobs.

Preset capture and explicit definitions expose a concrete object schema to agents.
Use `source: { mode: "photo", photoId, groups }` to capture confirmed edits, or
`source: { mode: "explicit", settingsVersion: 12, groups, values }` to save a
creative look without editing a photo. For example, `groups: ["color"]` requires
`values: { saturation: 5, vibrance: 22 }`. Explicit camera-dependent groups also
require `referencePhotoId`. Each included nested group exposes all required
controls/version fields; excluded group values are rejected. The managed Console
still requires its current hook-issued `requestId` on every tool call.

Managed-agent instructions and the deletion tool description require permission
for the identified preset. An explicit user instruction authorizes deletion
without another prompt. Otherwise the agent identifies its name/ID, asks in
Console and waits for agreement. Listing, creating or applying presets grants no
deletion permission. The server enforces exact identity/revision; it does not
claim to infer consent from conversation text.

## Verification boundary

Registered targets: `presets-model` (Node), `presets-service` and `presets-mcp`
(service), `presets-ui` (hidden Electron), and `presets-visual` (exclusive
foreground Electron). The [local acceptance record](../../artifacts/presets-acceptance/summary.md)
links bounded reports, failures and exact reruns. Coverage includes persistence,
both creation modes, complete groups, compatibility, stale revisions, source
independence, failed writes, frozen batches, hidden selection, Undo/Redo, no-ops,
cancellation/restart, clipboard preservation, recovery, keyboard/error/empty states
and native 1100 × 700 Console-open presentation.

Authenticated managed MCP transport checks exercise exact deletion and a
proposal/read followed by a later permission/deletion request. Deterministic
checks do not establish a model's conversational compliance. The previously
signed-in isolated Console profile is unavailable, so a live authenticated model
exercise of proposal → permission → deletion remains unverified. macOS/Windows
clients and processing-quality/performance acceptance are outside this evidence.

### Agent schema follow-up — November 6, 2026

A live request to create a Golden Hour look exposed an input-discovery failure:
the source-object union appeared as `unknown | unknown` in generated tool
declarations. The agent guessed `type`/`kind` and `settings` and both calls were
rejected. Source now has an explicit object type with `mode`, `settingsVersion`,
`groups` and `values`; shared field ownership and conditional schema rules
describe complete included groups. Runtime errors identify required/missing fields,
and managed-agent instructions show both supported creation forms.

The [follow-up record](../../artifacts/preset-schema-follow-up/summary.md)
retains the focused verification and live-client limit. The regression validates
create/update schemas with the MCP SDK, rejects the actual malformed request,
saves the corrected color/grading definition, and verifies unchanged photo
history and persistence. The isolated live client reached normal hook review;
its hooks were left untrusted, so that model creation check remains incomplete.
Restart the running application and resume Console to reload the updated tools.

### Appearance follow-up — November 6, 2026

The [appearance acceptance record](../../artifacts/preset-appearance/summary.md)
links the icon sheet, compact mockup, automated model/service/UI/MCP checks and
native Bazzite captures. Coverage includes partial appearance edits, invalid IDs,
stale revisions, old-store migration and rollback, unchanged historical sources,
keyboard choices/cancellation, restart, and expanded dialogs with Console open.
All nine colors exceed 3:1 against normal, hovered and selected neutral surfaces.
Live-model choice of a suitable marker remains unverified; the managed schema and
instructions are covered deterministically. Other platforms remain unverified.
