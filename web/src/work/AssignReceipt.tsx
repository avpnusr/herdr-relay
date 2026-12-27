// The receipt after an assignment [lc114-b2]: what was recorded, with one line from a held `work.assignment` read (moved by `work.head`). Non-modal; it takes no focus.
import "./work.css";
import { useEffect } from "preact/hooks";
import { queueItemHref } from "../route.ts";
import { Button } from "../ui/Button.tsx";
import { receiptLine, recordedText, type Receipt } from "./assignlogic.ts";
import { useRead } from "./useRead.ts";

export function AssignReceipt({ receipt, onClose }: { receipt: Receipt; onClose(): void }) {
  const read = useRead(receipt.count === 1 ? { t: "work.assignment", session: receipt.session, id: receipt.id } : undefined);
  const line = receiptLine(read.data?.assignment, receipt.name);
  useEffect(() => { // it belongs to the page it was made on
    window.addEventListener("hashchange", onClose);
    return () => window.removeEventListener("hashchange", onClose);
  }, []);
  return (
    <div class="w-receipt" data-testid="assign-receipt">
      <p dir="auto"><b>{recordedText(receipt)}</b></p>
      {line !== undefined && <p class="w-note" dir="auto">{line}</p>}
      <div class="w-receipt-acts">
        <Button href={queueItemHref(receipt.session, receipt.id)}>Open assignment</Button>
        <Button variant="secondary" onClick={onClose}>Close</Button>
      </div>
    </div>
  );
}
