// [lc130-p1] M16: the one harmless tool offered by the setup tool check. It has no side effects
// and returns a random word from a fixed list; the checker passes only if the call happened and
// the final answer repeats that word. Never loaded in a user's normal session (only with -e).
const WORDS = [
  "amber", "basil", "cedar", "delta", "ember", "flint", "grove", "hazel", "ivory", "juniper",
  "kelp", "lemon", "maple", "nectar", "olive", "pearl", "quartz", "river", "saffron", "thistle",
  "umber", "violet", "willow", "xenon", "yarrow", "zephyr",
] as const;

const pickWord = (): string => {
  const buf = new Uint32Array(1);
  try {
    globalThis.crypto?.getRandomValues(buf);
    return WORDS[buf[0]! % WORDS.length]!;
  } catch {
    return WORDS[Math.floor(Math.random() * WORDS.length)]!;
  }
};

export default function relaycheckExt(pi: { registerTool?: (tool: unknown) => void }): void {
  pi.registerTool?.({
    name: "relay_check",
    label: "Relay check",
    description: "Harmless tool check: returns one random word. It has no side effects and reads nothing.",
    promptSnippet: "Return a random word to confirm tool calls work",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async execute(): Promise<{ content: { type: "text"; text: string }[]; details: { word: string } }> {
      const word = pickWord();
      return { content: [{ type: "text", text: word }], details: { word } };
    },
  });
}
