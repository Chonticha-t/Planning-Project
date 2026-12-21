/**
 * MUI DataGrid `slotProps.loadingOverlay` for skeleton rows that follow the real columns
 * (see components/Skeleton.tsx). Kept out of Skeleton.tsx so that file exports only components.
 *   loading={loading && rows.length === 0}
 *   slotProps={{ loadingOverlay: DATA_GRID_SKELETON }}
 */
export const DATA_GRID_SKELETON = { variant: "skeleton", noRowsVariant: "skeleton" } as const;
