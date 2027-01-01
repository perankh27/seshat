import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { useI18n } from "../i18n";

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  ariaLabel?: string;
  className?: string;
  hideHeader?: boolean;
  children: ReactNode;
}

export function ModalDialog({
  open,
  onClose,
  title,
  ariaLabel,
  className,
  hideHeader = false,
  children,
}: ModalDialogProps) {
  const { tx } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const generatedTitleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      prevFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      el.showModal();
      // React's `autoFocus` does not emit the HTML `autofocus` attribute, so showModal() in
      // WebKitGTK/Safari focuses the header close button instead of the primary input.
      const focusTarget =
        el.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)") ??
        el.querySelector<HTMLElement>(
          '.dialog-body input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not(:disabled), .quick-input-bar input:not(:disabled)',
        );
      if (focusTarget) {
        focusTarget.focus({ preventScroll: true });
        requestAnimationFrame(() => {
          if (el.open) focusTarget.focus({ preventScroll: true });
        });
      }
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  // Light-dismiss fallback when closedby="any" is unsupported (e.g. WebKitGTK / Safari)
  useEffect(() => {
    const el = ref.current;
    if (!el || "closedBy" in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        el.close();
      }
      pressedOutside = false;
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointerup", onUp);
    };
  }, []);

  const titleId = title ? generatedTitleId : undefined;

  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby={titleId}
      aria-label={!title ? ariaLabel : undefined}
      closedby="any"
      onClose={(e) => {
        e.currentTarget.returnValue = "";
        onClose();
        const prev = prevFocusRef.current;
        prevFocusRef.current = null;
        if (prev && prev.isConnected) {
          requestAnimationFrame(() => prev.focus({ preventScroll: true }));
        }
      }}
    >
      {!hideHeader && title && (
        <div className="dialog-header">
          <h1 id={titleId} className="dialog-title">
            {title}
          </h1>
          <button
            type="button"
            className="icon-btn"
            aria-label={tx("Dialog schließen", "Close dialog")}
            onClick={() => ref.current?.close()}
          >
            <X size={18} />
          </button>
        </div>
      )}
      {children}
    </dialog>
  );
}
