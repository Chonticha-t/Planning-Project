import { toDMY } from "../../SO_Balance/utils/soBalanceUtils.ts";

// Skip Due removes the lot's Assign Due on the server (an assignment would otherwise outrank the
// skip and nothing would move), so the confirm dialog says so before the planner confirms.
export const assignRemovalNotice = (assignedDueDate: string | null | undefined): string | null =>
  assignedDueDate ? `This also removes Assign Due to ${toDMY(assignedDueDate)}.` : null;

export const skipSuccessMessage = (
  lotNo: string | null | undefined,
  skippedDueDate: string,
  newDueDate: string | null | undefined,
  unassignedDueDate: string | null | undefined,
): string => {
  const moved = newDueDate
    ? `Skipped Lot ${lotNo} from ${toDMY(skippedDueDate)} to Due Date ${toDMY(newDueDate)}`
    : `Skipped Lot ${lotNo} (${toDMY(skippedDueDate)}) — waiting for next Due Date`;
  return unassignedDueDate ? `${moved}. Assign Due to ${toDMY(unassignedDueDate)} removed.` : moved;
};
