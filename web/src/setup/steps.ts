// The eight steps of the wizard. The one-line texts stand in until each step has its page.
import { SETUP_STEPS, type SetupStep } from "../../../src/shared/setup.ts";

const TEXTS: Record<SetupStep, { title: string; line: string }> = {
  1: { title: "Welcome and system checks", line: "pi is the agent needed to fully work with Herdr Relay; this step also checks your system." },
  2: { title: "Herdr and service", line: "Where herdr is, and how the service runs." },
  3: { title: "Access and network", line: "Where you will open Herdr Relay." },
  4: { title: "Providers and models", line: "Sign in to model providers and pick a default model." },
  5: { title: "Agents and teams", line: "The team you can start from the browser." },
  6: { title: "Optional features", line: "Containers, meters and alerts; all of them can wait." },
  7: { title: "Review and apply", line: "What will change, before it changes." },
  8: { title: "Final check", line: "Real checks of the finished setup." },
};
export const STEP_COUNT = SETUP_STEPS.length;
export const stepText = (n: SetupStep): { title: string; line: string } => TEXTS[n];
