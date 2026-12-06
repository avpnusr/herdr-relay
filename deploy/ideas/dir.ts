// The ONE place the command learns where the ideas live. The installer writes the INSTALLED copy of this file with the absolute data dir baked in;
// this committed placeholder is `undefined`, so a run from the working copy (or from a half-installed tree) exits 2 `not installed`. The program never
// reads XDG_DATA_HOME, HOME or a config key for the dir, and neither does a pane's environment reach it.
export const IDEAS_DIR: string | undefined = undefined;
