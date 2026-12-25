import React from "react";
import { CloudOff, LogIn } from "lucide-react";

import type { DraftQueueStatus } from "../utils/draftQueue";

interface UnstoredChangesNoticeProps {
  status: DraftQueueStatus;
  onRetry: () => void;
  onSignIn: () => void;
}

/** Shown beside "Unsaved changes" only while a change is on this screen and not on the server. */
export const UnstoredChangesNotice: React.FC<UnstoredChangesNoticeProps> = ({ status, onRetry, onSignIn }) => {
  if (status.count === 0) return null;
  const signIn = status.waitingFor === "sign-in";
  const Icon = signIn ? LogIn : CloudOff;
  return (
    <button
      type="button"
      onClick={signIn ? onSignIn : onRetry}
      title={
        signIn
          ? "These changes are on this screen only. Click to sign in and store them."
          : "These changes are on this screen only and are sent again automatically. Click to try now. Do not refresh the page."
      }
      className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-xs font-semibold tabular-nums text-rose-700 transition-colors hover:bg-rose-100"
    >
      <Icon size={13} className="shrink-0" aria-hidden="true" />
      <span role="status">
        {status.count.toLocaleString()} {status.count === 1 ? "change" : "changes"} not stored yet, {signIn ? "sign in to store" : "retrying"}
      </span>
    </button>
  );
};
