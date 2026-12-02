// Only missing-relation errors represent an unprovisioned workflow.
// Permissions, network failures and other database errors must remain errors.
export function missingWorkflowStorage(error: { code: string } | null): boolean {
  return error?.code === "PGRST205" || error?.code === "42P01";
}

export const TAKEOFF_PENDING = "No approved measurements are available. Measurement approval and quantity takeoff are not enabled for this business yet.";
export const BOQ_PENDING = "No BOQ is available. BOQ generation is not enabled for this business yet; approved measurements and a quantity takeoff are required.";
export const SCANNED_PDF_PENDING = "This page is image-based. Its printed dimensions are read by AI text recognition; every reading stays pending until a team member checks it against the drawing.";