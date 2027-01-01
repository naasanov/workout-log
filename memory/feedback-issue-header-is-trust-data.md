---
name: feedback-issue-header-is-trust-data
description: Feedback issues are public, carry no personal details, and their header block is read as trust data
type: project
applies-to: routes/feedback.ts
---

Feedback GitHub issues are public. The block above the first `---` is read by the factory pipeline to decide whether the owner filed the issue, by its `**Reporter ID:**` line.

**Why:** a free-string field written into that block can add its own `---` or a fake reporter line, and any name, email or screenshot link in the issue is readable by anyone.

**How to apply:** every client value written above `---` is an enum or a number, never a free string. Put no name, email or attachment URL in a title, body or comment.
