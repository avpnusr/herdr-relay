// The scroll owners of the page [lc74 T4a]: the e2e proof of "ONE scroller" (the design, part 5 C).
// Both helpers run IN the page (page.evaluate) and name every element that can scroll vertically.
// A scroller is named by its data-testid when it has one, else by its tag and classes ("div.r-conv-list").
// The rules (the design, part 5 C, checks 1 and 2):
//   active: overflow-y auto|scroll, clientHeight > 0, scrollHeight > clientHeight + 1, visible, NOT inside [inert], NOT a TEXTAREA.
//           Plus document.scrollingElement when it is taller than the window.
//   latent: the same, but inside the drawer and WITHOUT the overflow condition (a nested scroller that happens not to overflow).
import type { Page } from "playwright-core";

export interface ScrollOwner {
  /** the data-testid of the element, else "tag.class" */
  label: string;
  /** the computed overflow-y */
  overflowY: string;
  clientHeight: number;
  scrollHeight: number;
}

/** The page-side scan. `mode` is "active" or "latent". */
const scan = (page: Page, mode: "active" | "latent"): Promise<ScrollOwner[]> =>
  page.evaluate((m) => {
    const name = (el: Element): string => {
      const id = el.getAttribute("data-testid");
      if (id !== null && id !== "") return id;
      const cls = typeof el.className === "string" ? el.className.trim() : "";
      return cls === "" ? el.tagName.toLowerCase() : `${el.tagName.toLowerCase()}.${cls.split(/\s+/).join(".")}`;
    };
    const visible = (el: Element): boolean => {
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const scrolls = (el: Element): boolean => {
      const oy = getComputedStyle(el).overflowY;
      return oy === "auto" || oy === "scroll";
    };
    /** inside an inert subtree: the modal lock makes the room and the sidebar inert, so they are not scrollers of the drawer */
    const inert = (el: Element): boolean => el.closest("[inert]") !== null;
    const of = (el: Element): ScrollOwner => ({
      label: name(el),
      overflowY: getComputedStyle(el).overflowY,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    });
    const out: ScrollOwner[] = [];
    if (m === "latent") {
      const drawer = document.querySelector('[data-testid="room-drawer"]');
      if (drawer === null) throw new Error("the drawer is not open");
      for (const el of [drawer, ...drawer.querySelectorAll("*")]) {
        if (el.tagName === "TEXTAREA") continue;
        if (!scrolls(el) || !visible(el) || inert(el)) continue;
        out.push(of(el));
      }
      return out;
    }
    for (const el of document.querySelectorAll("*")) {
      if (el.tagName === "TEXTAREA") continue;
      if (!scrolls(el) || !visible(el) || inert(el)) continue;
      if (el.clientHeight <= 0) continue;
      if (el.scrollHeight <= el.clientHeight + 1) continue;
      out.push(of(el));
    }
    const doc = document.scrollingElement;
    if (doc !== null && doc.scrollHeight > window.innerHeight + 1) {
      out.push({ label: "document", overflowY: "auto", clientHeight: window.innerHeight, scrollHeight: doc.scrollHeight });
    }
    return out;
  }, mode);

/** Every element that scrolls vertically RIGHT NOW (its content overflows it). The room and the sidebar are inert while the drawer is open, so they are not in the list. */
export const activeScrollers = (page: Page): Promise<ScrollOwner[]> => scan(page, "active");

/** Every element inside the drawer that CAN scroll (overflow-y auto|scroll), even when its content happens to fit. Catches a nested scroller. */
export const latentScrollers = (page: Page): Promise<ScrollOwner[]> => scan(page, "latent");

/** The labels of the owners: the shape the assertions use. */
export const labels = (owners: ScrollOwner[]): string[] => owners.map((o) => o.label);
