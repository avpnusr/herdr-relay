// The two-tap guard of the "clear activity" button: the first tap arms it for ARM_MS, a second tap while armed fires ONCE and disarms.
// Timeout, blur and a route change disarm it. Pure: the timer is injected, the Sidebar keeps one in a ref and mirrors `onChange` into state.
export const ARM_MS = 4000;

export interface Timer { set(fn: () => void, ms: number): unknown; clear(id: unknown): void }
const realTimer: Timer = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>) };

export interface ClearArm {
  /** a tap on the button: arms, or (armed) fires and disarms */
  tap(): void;
  /** timeout, blur, route change, unmount */
  disarm(): void;
  readonly armed: boolean;
}

export function createArm(fire: () => void, onChange: (armed: boolean) => void = () => {}, timer: Timer = realTimer): ClearArm {
  let armed = false;
  let id: unknown;
  const set = (v: boolean): void => { if (armed !== v) { armed = v; onChange(v); } };
  const disarm = (): void => { if (id !== undefined) { timer.clear(id); id = undefined; } set(false); };
  return {
    tap() {
      if (armed) { disarm(); fire(); return; } // disarm FIRST: a second fire needs two more taps
      set(true);
      id = timer.set(() => { id = undefined; set(false); }, ARM_MS);
    },
    disarm,
    get armed() { return armed; },
  };
}
