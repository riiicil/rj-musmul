# DOCS_STYLE.md — Documentation Standards & Templates

Standardization guide for all documentation in **RJ Musmul**.

## 1. General Rules

1. **Language:** All documentation, UI copy, logs, and commit messages are written in **English**.
2. **Zero Native Emoji Policy:** Native emoji characters are strictly prohibited everywhere. Use plain bracketed status tags: `[COMPLETE]`, `[IN_PROGRESS]`, `[PLANNED]`, `[DEFERRED]`, `[BLOCKED]`, `[GO]`, `[NO-GO]`, `[LOCKED]`.
3. **Chronological Ordering:** In `docs/agent-logs/YYYY-MM-DD.md`, place **newest entries at the top** and reset numbering per file starting at `Session Entry 1` at the bottom.
4. **Alerts:** Use standard GitHub alerts (`> [!NOTE]`, `> [!IMPORTANT]`, `> [!WARNING]`) sparingly; never nest alerts.
5. **Links:** Use relative markdown links (`[AGENTS.md](../AGENTS.md)`).

## 2. Daily Agent Log Template (`docs/agent-logs/YYYY-MM-DD.md`)

```markdown
# Agent Log — YYYY-MM-DD

---

<!-- NEW ENTRIES GO HERE — newest at top, oldest at bottom -->

## Session Entry <N> — <Concise Title>

**Time:** ~HH:MM WIB
**Branch:** `task/<branch-name>`
**Commit:** `<hash>` `<commit-message>`
**Product code changed:** YES | NO
**Pushed:** YES | NO

### What Was Done
- **<Area> (`<path>`):** <Detail>
- **Verification:** <Commands executed and results>

---
```

## 3. Handoff Template (`docs/HANDOFF.md`)

Keep `HANDOFF.md` concise and operational:
1. Immediate Operational State (milestone, branch, latest commit, tree status, build/test state)
2. Active In-Flight Context
3. Actionable Next Steps
4. Critical Gotchas & Architectural Traps
5. How to Run & Verify Locally
6. Recent Session Handoff Log table
