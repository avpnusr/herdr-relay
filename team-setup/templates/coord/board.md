# Board (append-only; one line per entry)

Format: `[HH:MM] <from> -> <to|all> | <KIND> | <text, max 5 lines>`; KIND = FACT | REQUEST | ANSWER | DONE | BLOCKED | INTERFACE.
Append with: `printf '%s\n' "[HH:MM] <from> -> <to|all> | <KIND> | <text>" >> .herdr-team/board.md`
Never edit or delete other people's entries.

