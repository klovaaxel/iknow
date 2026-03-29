---
name: scoped-commits
description: Splits working tree changes into logical groups and creates small, scoped commits. Use when the user wants to split changes into multiple commits, commit by concern/feature, create small or logical commits, or organize staged changes by what they relate to.
---

# Scoped Commits

## Goal

Turn a messy working tree into a series of **small, single-purpose commits**. Each commit should contain only changes that belong to one logical unit (one feature, one fix, one refactor, or one docs update).

## Workflow

1. **See what changed**: `git status` and `git diff` (and `git diff --staged` if something is already staged).
2. **Group changes** by what they relate to (see Grouping strategies below).
3. **Review before committing**: Before creating commits, run a quick review of the changes (and proposed groups) using the same standards as [pre-pr-review](.cursor/skills/pre-pr-review/SKILL.md): logic, file structure, conventions, no debug/TODOs. Fix or flag issues before committing.
4. **For each group**: stage only that group, then commit with a clear message. Repeat until the working tree is clean.

## Grouping strategies

- **By concern**: e.g. "auth" vs "UI" vs "tests" vs "docs". Put all auth-related edits in one commit, all UI in another.
- **By type of change**: e.g. refactor in one commit, new feature in another, fix in another. Avoid mixing refactors with behavior changes when possible.
- **By layer**: e.g. API/types in one commit, components in another, config or tooling in another.
- **By file or area**: Sometimes one commit per file (or per small set of related files) is enough when each file has a clear purpose.

Prefer **fewer, slightly larger commits** that are still single-purpose over many trivial one-line commits. "One logical change" is the rule.

## Staging

- **By path**: `git add <path>` or `git add <dir>/` to stage whole files or directories for one commit.
- **By hunk**: `git add -p` (or `git add --patch`) to interactively stage only some hunks of a file. Use when one file mixes several concerns.
- **Reset between commits**: After each commit, ensure only the next group is staged before committing again.

## Commit message best practices

**Subject line (first line)**:

- 50 characters or less
- Imperative mood: "add pagination" not "added pagination"
- No period at the end
- Summarize _what_ the commit does, not how

**Body** (optional, blank line after subject):

- Add when the change needs context (why, tradeoffs, breaking changes)
- Wrap at 72 characters
- Explain _what_ and _why_, not _how_ (the diff shows how)

**Other**:

- Each commit should leave the codebase in a working state (atomic)
- Avoid vague subjects: "fix", "WIP", "updates", "misc"
- One logical change per commit

## Example

**Before**: Mixed changes in `src/auth.ts`, `src/api.ts`, `docs/readme.md`.

**After**:

1. Commit 1: `git add src/auth.ts` → `Validate token expiry in auth middleware`
2. Commit 2: `git add src/api.ts` → `Add pagination to list endpoint`
3. Commit 3: `git add docs/readme.md` → `Update API examples in readme`

## What to do as the agent

1. Run `git status` and `git diff` to see all changes.
2. Propose a **list of commit groups** (short label + which paths/hunks belong to each).
3. **Review** the changes (and groups) against [pre-pr-review](.cursor/skills/pre-pr-review/SKILL.md) checklist: logic, file structure, conventions, no debug/TODOs. Fix or report issues before committing.
4. For each group, run the staging commands and then `git commit -m "message"`.
5. After all commits, run `git status` and optionally `git log -3 --oneline` to confirm.

If the user has many files and the diff is large, propose the grouping first and get confirmation before executing commits, unless they asked you to do it in one go.
