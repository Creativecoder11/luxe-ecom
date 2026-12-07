import type { BomStatus, QualityStatus, WorkOrderStatus } from "@/generated/prisma/enums";
import { divideRounded } from "@/lib/big-minor";
import { MAX_STORED_MINOR } from "@/lib/money";

/** Production rules (FR-ERP-01): pure. */

type Tone = "neutral" | "info" | "warning" | "success" | "danger";

export const BOM_STATUS: Record<BomStatus, { label: string; tone: Tone }> = {
  DRAFT: { label: "Draft", tone: "neutral" },
  ACTIVE: { label: "Active", tone: "success" },
  RETIRED: { label: "Retired", tone: "neutral" },
};

export const WORK_ORDER_STATUS: Record<WorkOrderStatus, { label: string; tone: Tone }> = {
  DRAFT: { label: "Draft", tone: "neutral" },
  RELEASED: { label: "Released", tone: "info" },
  IN_PROGRESS: { label: "In progress", tone: "warning" },
  COMPLETED: { label: "Completed", tone: "success" },
  CANCELLED: { label: "Cancelled", tone: "danger" },
};

export const QUALITY_STATUS: Record<QualityStatus, { label: string; tone: Tone }> = {
  PENDING: { label: "Not checked", tone: "neutral" },
  PASSED: { label: "Passed", tone: "success" },
  FAILED: { label: "Failed", tone: "danger" },
};

const NEXT: Readonly<Record<WorkOrderStatus, readonly WorkOrderStatus[]>> = {
  DRAFT: ["RELEASED", "CANCELLED"],
  RELEASED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export function canMoveWorkOrder(from: WorkOrderStatus, to: WorkOrderStatus): boolean {
  return NEXT[from].includes(to);
}

const MAX_INT = 2_147_483_647;

/** Units of one component for a planned quantity: qty × planned ÷ output, rounded up to whole units. */
export function requiredQuantity(quantityPerBatch: number, plannedQty: number, outputQty: number): number {
  const batch = BigInt(outputQty);
  const needed = (BigInt(quantityPerBatch) * BigInt(plannedQty) + batch - BigInt(1)) / batch;
  if (needed > BigInt(MAX_INT)) throw new RangeError("material quantity is too large");
  return Number(needed);
}

/**
 * The path from an output back to itself through its components and the other ACTIVE BOMs, or null.
 * `activeComponents` maps an output variant to the components of its ACTIVE BOM; the output's own
 * entry is ignored because the BOM being checked replaces it.
 */
export function findBomCycle(outputVariantId: string, componentIds: readonly string[], activeComponents: ReadonlyMap<string, readonly string[]>): string[] | null {
  const visited = new Set<string>();
  const stack = componentIds.map((id) => [outputVariantId, id]);
  while (stack.length) {
    const path = stack.pop()!;
    const current = path[path.length - 1]!;
    if (current === outputVariantId) return path;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of activeComponents.get(current) ?? []) stack.push([...path, next]);
  }
  return null;
}

/** Average unit cost of everything consumed so far for one material. */
export function averageConsumedCost(consumedBefore: number, unitCostBefore: number | null, quantity: number, unitCost: number): number {
  if (consumedBefore <= 0 || unitCostBefore === null) return unitCost;
  return Number(divideRounded(BigInt(consumedBefore) * BigInt(unitCostBefore) + BigInt(quantity) * BigInt(unitCost), BigInt(consumedBefore + quantity)));
}

/** (material + other cost) ÷ good units, rounded to the nearest minor unit; null when it cannot be stored. */
export function outputUnitCost(materialCostMinor: bigint, otherCostMinor: bigint, goodQty: number): number | null {
  if (!Number.isInteger(goodQty) || goodQty <= 0) throw new RangeError("good units must be a positive integer");
  const cost = divideRounded(materialCostMinor + otherCostMinor, BigInt(goodQty));
  return cost > BigInt(MAX_STORED_MINOR) ? null : Number(cost);
}

/** Why a work order cannot be completed yet, or null. */
export function completionBlockedReason(input: { status: WorkOrderStatus; qualityStatus: QualityStatus; materials: readonly { consumedQty: number }[] }): string | null {
  if (!canMoveWorkOrder(input.status, "COMPLETED")) return "Only work orders in progress can be completed.";
  if (input.qualityStatus !== "PASSED") return "Quality must be passed before completion.";
  if (input.materials.some((m) => m.consumedQty === 0)) return "Record consumption for every material first, so the cost is complete.";
  return null;
}
