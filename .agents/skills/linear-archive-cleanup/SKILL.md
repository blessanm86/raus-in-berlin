---
name: linear-archive-cleanup
description: Free Linear Free-plan issue capacity by auditing and reversibly archiving completed Raus in Berlin issues in Blesscorp. Use for Linear issue quota cleanup, archive pilots, and verifying restored capacity.
---

# Linear archive cleanup

This workflow uses the [Linear GraphQL archive mutation](https://raw.githubusercontent.com/linear/linear/master/packages/sdk/src/schema.graphql). It preserves issues and their original links. Archiving a parent can cascade to its children. Use completed leaves only and pass `trash: false`. The helper is limited to the Blesscorp workspace and the Raus in Berlin project.

1. Use the connected Linear CLI or tool to count current unarchived workspace issues and check the current plan limit. Count all workspace projects. Choose a batch sized to the requested headroom. Look at old Done issues with no children, no active cycle, and no links or dependencies to open work. Keep issues for active decisions and ongoing incidents accessible in the default views. If durable decisions are scattered across candidates, summarize them in a project doc with links to their original tickets.
2. Use the local helper to write a read-only plan for the chosen issue IDs. It rechecks workspace, project, status, absence of any cycle or children (including archived children), and archive flags. Use a fresh private directory for plans and receipts.
3. When the user has authorized archiving, use the helper on an issue from the plan as a pilot. Verify it disappears from the normal issue list, remains readable by its original link, and reduces the workspace count by one. Then apply the plan to the remaining authorized IDs. The helper rejects issues updated since planning and prints a receipt for each verified archive. After an API error or lost response, read the issue back before attempting another write.
4. Recount the workspace. Confirm the archived IDs are absent from the default list and present in the inventory that includes archives. Report the number archived and remaining slots. For recovery, restore through Linear's archive view.

Run the examples from this skill's directory with Python 3.9 or newer. To run from another directory, pass the full path to `scripts/archive.py`.

```sh
python3 scripts/archive.py plan BLE-24 BLE-25 > /private/path/plan.json
python3 scripts/archive.py apply --plan /private/path/plan.json BLE-24
python3 scripts/archive.py apply --plan /private/path/plan.json BLE-25
```

Use a current slate of ticket IDs. The examples are historical. An apply invocation accepts only IDs explicitly listed on the command line and included in the plan. It stops on the first rejection and does not retry mutations.

The helper reads the API key from `~/.config/linear-archive/api-key`, or an explicit `--key-file` before the subcommand. The key file must be a private regular file owned by the current user. If the key is missing or revoked, request a current key through a protected local file and ask for the path only. Keep keys out of skill files, chat, CLI arguments, and Git.

In the first verified cleanup, archiving 35 completed leaves reduced the unarchived count from 264 to 229. Recheck the current count every time.
