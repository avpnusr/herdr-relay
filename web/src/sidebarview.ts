// Pure rules of the sidebar declutter [lc46 U3].

/** The "spaces" section is a copy of the session row when there is one space with the session's name; with none there is nothing to show. */
export const showSpaces = (spaces: readonly { label: string }[], sessionName: string | undefined): boolean =>
  spaces.length > 0 && !(spaces.length === 1 && spaces[0]!.label === sessionName);

/** A group heading only helps in grouped mode, and not for the single group that bears the session's name. */
export const groupHeadShown = (grouped: boolean, groupCount: number, space: string, sessionName: string | undefined): boolean =>
  grouped && !(groupCount === 1 && space === sessionName);

/** The two texts of the one-line agent row: a dimmed place and the agent name. */
export const agentLine = (r: { space: string; tab: string; label: string }, grouped: boolean): { dim: string; main: string } =>
  ({ dim: grouped ? r.tab : `${r.space} · ${r.tab}`, main: r.label });
