### Added

- **Copy your GoAhead data folder and check your free disk space before you upgrade.** The database changes from version 74 to version 94. You cannot undo this change, and an older GoAhead cannot open the data after it.
- **Update each joined server to this version too.** Most of the new features on a joined server need it.
- Dashboard: agents can keep charts, numbers and report pages on one page. A card can refresh with a command, without a model.
- Agents can show charts in their replies, such as line, bar, pie and Gantt charts.
- Email: read and write mail from your mailboxes in the app. Agents can sort mail and prepare replies. A person must always press Send.
- Ask about the screen on a Mac: select an area of the screen, mark it and ask an agent.
- Open a terminal in the folder of an agent, and split the side panel into groups.
- Workflows have starter templates, a builder chat, email steps, a queue and a list of runs.
- A routine can have an end time and a check script that decides if the model must run.
- Channels can retry an agent that does not answer, and you can set how many agents work at the same time.
- When Claude is busy, you can retry the same message, or retry it on another model.
- Add more than one API key for a provider, and let agents use the account with the most room.
- Connect more than one GitHub account.
- Write rules that apply to every agent on a server.
- New notification settings: choose the kinds of alerts, make exceptions for a server, agent or channel, and mute for a time.
- Other apps, such as Claude and Cursor, can control the agents that you choose, with a key.
- An agent on a server can use your own computer after you approve it.
- Change cell values and formulas in the preview of an Excel file.
- Proactivity: an agent can check in before a deadline or find a schedule conflict. It is off until you turn it on in Settings > Proactivity.
- Agents can use the Chrome profiles where you are signed in. This is off until you turn it on in Settings > Computer Use.

### Changed

- **Routines that report to the main chat now run in a background thread.** The report still comes to the main chat, and you can continue the chat while a run works. This also applies to your existing routines.
- A chat opens at the place where you stopped reading.
- Joined servers send only what changed, so they open and reconnect faster.
- A full agent memory moves the entries that it uses least to an archive. Before, they could be lost.
- Storage sizes now show the space that files use on the disk.

### Fixed

- Many fixes for Claude, Codex, Gemini and the other providers. For example, a reply no longer shows two times, and Stop ends a turn that does not respond.
- Long chats, search and startup are faster.

### Security

- Agents that a role hides from a member stay hidden in channels too.
- Members can no longer read the keys of MCP servers that other people added.
