# High token and disk use during mobile QA, 23–24 November 2026

**Status on 10 December:** The fixes shipped in GoAhead v0.41.0 (`5e29ea84`: per-turn limit, install guard, mobile QA reservation, 120k compaction). Token savings and peak RAM on the affected Mac still need measurement.

## What happened

On 24 November at 11:46 IST, the user asked for a UX review of the app. At 11:48, the user asked the team to use the simulator already running the app. During the review, QA found that checkout text clipped at the largest iOS text size. At 13:02, the coordinator made a fix and a retest a condition for recommending release. The exported messages contain no user request for that condition.

Between 13:38 and 13:41, the developer agent reported taking over the shared simulator while the QA runner was still active. It changed the app state and the local API on port 4000. QA then saw sign-in errors, so that run could not establish whether checkout worked. At 13:51, the user asked the team to stop large-text work. The coordinator relayed the instruction, but the developer agent reported another run at 13:54. It confirmed the stop and restoration of the simulator at 13:57, after the user contacted it directly.

## Resource use

The evidence includes 1,157 message records and 1,101 usage records for four agents, the all-agent usage dashboard, and disk measurements from the affected Mac.

- The four agents processed **258.14 million tokens** across several tasks. **97.8%** was cached input. One developer turn that included large-text work accounted for **16.82 million** tokens. The export gives totals per turn. The share attributable to the font check alone and its effect on the Claude seat quota remain unknown.
- Fable accounted for **62.29 million tokens for Dev** and **13.84 million for Anaya**. The all-agent dashboard showed **108.71 million Fable tokens**. The messages and usage records identify the model used but do not identify who selected it.
- One native QA folder occupied **5.03 GiB on disk**. It contained iOS Pods, Android virtual-device data, and native build outputs. The disk listing and messages do not establish which setup command created the folder or whether a runtime was downloaded twice. The export contains no peak RAM measurement.

## Changes and verification

All 47 Claude adapter tests passed. Focused checks also passed for model selection, delegated stops, device reservations, and storage accounting. Node, renderer, and translation package type checks passed. The general release notes are in [the change entry](../../changelog.d/master.md).

| Area | Change |
| --- | --- |
| Model choice | Agent tools reject changes to the provider, model, or reasoning effort. A new teammate inherits the caller’s settings. When a selected model is unavailable, the user can retry or choose another model. An existing Fable selection stays in effect until the user changes it. |
| Agent creation and QA scope | A role-only creation request starts with a brief greeting. For a font check, instructions direct the agent to inspect the relevant style first, reuse an installed device if needed, and ask before downloading a runtime or expanding the check. A review finding starts a fix or a release check only when the user or project requires it. |
| Device handoff and stop | Agents can reserve the shared mobile test device, app state, API, and bundler. They must check for an active runner and restore state before handoff. A coordinator can stop one delegated task and check for confirmation. Detached test processes still need cleanup by their operator. |
| Storage, memory, and browser | The host storage total now includes unassigned folders under the managed Agents and Bots directories. Claude releases idle processes sooner. For a visual check, an agent can use an installed browser selected by the user when Computer Use is enabled. |
