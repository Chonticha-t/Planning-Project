import toast from "react-hot-toast";

/** Every board change uses this one toast, so its button always belongs to the last change. */
const BOARD_TOAST_ID = "board-change";

export const dismissBoardToast = () => toast.dismiss(BOARD_TOAST_ID);

interface BoardToastOptions {
  text: string;
  /** Shown under the text; alert marks what needs a look (over 100%, late, pushed to Overflow). */
  details: { text: string; alert?: boolean }[];
  actionLabel: "Undo" | "Redo";
  onAction: () => void;
}

export const showBoardToast = ({ text, details, actionLabel, onAction }: BoardToastOptions) => {
  toast.success(
    <div className="planning-summary-gate leveling-theme flex items-center gap-3 whitespace-nowrap">
      <div className="min-w-0 leading-snug tabular-nums">
        <div className="max-w-[360px] truncate text-[13px] font-semibold text-base-content">{text}</div>
        <div className="text-[11.5px] font-medium text-base-content/65">
          {details.map((item, index) => (
            <span key={item.text}>
              {index > 0 && " · "}
              <span className={item.alert ? "font-semibold text-rose-600" : undefined}>{item.text}</span>
            </span>
          ))}
        </div>
      </div>
      <button
        type="button"
        onClick={onAction}
        className="h-8 shrink-0 cursor-pointer rounded-lg px-3 text-[13px] font-bold text-[#4f46e5] transition-colors hover:bg-[#eef2ff]"
      >
        {actionLabel}
      </button>
    </div>,
    // At the top with every other toast; the bottom centre belongs to the board's action bar.
    { id: BOARD_TOAST_ID, duration: 7000, style: { maxWidth: "92vw", padding: "6px 8px 6px 14px" } }
  );
};
